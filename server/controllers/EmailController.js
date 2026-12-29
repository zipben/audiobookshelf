const { Request, Response, NextFunction } = require('express')
const Logger = require('../Logger')
const SocketAuthority = require('../SocketAuthority')
const Database = require('../Database')
const NewBooksDigestManager = require('../managers/NewBooksDigestManager')
const TokenManager = require('../auth/TokenManager')
const { validateSettings, getNextSendAt, isValidUnsubscribeSignature } = require('../utils/newBooksDigest')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

class EmailController {
  constructor() {}

  /**
   * GET: /api/emails/settings
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  getSettings(req, res) {
    res.json({
      settings: Database.emailSettings
    })
  }

  /**
   * PATCH: /api/emails/settings
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateSettings(req, res) {
    const updated = Database.emailSettings.update(req.body)
    if (updated) {
      await Database.updateSetting(Database.emailSettings)
    }
    res.json({
      settings: Database.emailSettings
    })
  }

  /**
   * POST: /api/emails/test
   *
   * @this {import('../routers/ApiRouter')}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async sendTest(req, res) {
    this.emailManager.sendTest(res)
  }

  /**
   * POST: /api/emails/ereader-devices
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateEReaderDevices(req, res) {
    if (!req.body.ereaderDevices || !Array.isArray(req.body.ereaderDevices)) {
      return res.status(400).send('Invalid payload. ereaderDevices array required')
    }

    const ereaderDevices = req.body.ereaderDevices
    for (const device of ereaderDevices) {
      if (!device.name || !device.email) {
        return res.status(400).send('Invalid payload. ereaderDevices array items must have name and email')
      }
    }

    const updated = Database.emailSettings.update({
      ereaderDevices
    })
    if (updated) {
      await Database.updateSetting(Database.emailSettings)
      SocketAuthority.adminEmitter('ereader-devices-updated', {
        ereaderDevices: Database.emailSettings.ereaderDevices
      })
    }
    res.json({
      ereaderDevices: Database.emailSettings.ereaderDevices
    })
  }

  /**
   * POST: /api/emails/send-ebook-to-device
   * Send ebook to device
   * User must have access to device and library item
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async sendEBookToDevice(req, res) {
    Logger.debug(`[EmailController] Send ebook to device requested by user "${req.user.username}" for libraryItemId=${req.body.libraryItemId}, deviceName=${req.body.deviceName}`)

    const device = Database.emailSettings.getEReaderDevice(req.body.deviceName)
    if (!device) {
      return res.status(404).send('Ereader device not found')
    }

    // Check user has access to device
    if (!Database.emailSettings.checkUserCanAccessDevice(device, req.user)) {
      return res.sendStatus(403)
    }

    const libraryItem = await Database.libraryItemModel.getExpandedById(req.body.libraryItemId)
    if (!libraryItem) {
      return res.status(404).send('Library item not found')
    }

    // Check user has access to library item
    if (!req.user.checkCanAccessLibraryItem(libraryItem)) {
      return res.sendStatus(403)
    }

    const ebookFile = libraryItem.media.ebookFile
    if (!ebookFile) {
      return res.status(404).send('Ebook file not found')
    }

    // Block PDF files from being sent to a device (server setting)
    if (Database.serverSettings.blockPdfSendToDevice && ebookFile.ebookFormat?.toLowerCase() === 'pdf') {
      Logger.info(`[EmailController] Blocked sending PDF ebook to device (blockPdfSendToDevice enabled) for libraryItemId=${libraryItem.id}`)
      return res.status(400).send('PDF files cannot be sent to a device')
    }

    // Block ebook files larger than the configured max file size (server setting, in MB, 0 = no limit)
    const maxEbookFileSizeMB = Database.serverSettings.maxEbookFileSizeMB
    const ebookFileSize = ebookFile.metadata?.size || 0
    if (maxEbookFileSizeMB > 0 && ebookFileSize > maxEbookFileSizeMB * 1024 * 1024) {
      Logger.info(`[EmailController] Blocked sending ebook to device. File size ${ebookFileSize} bytes exceeds limit of ${maxEbookFileSizeMB}MB for libraryItemId=${libraryItem.id}`)
      return res.status(400).send(`Ebook file is too large to send to a device (max ${maxEbookFileSizeMB} MB)`)
    }

    this.emailManager.sendEBookToDevice(ebookFile, device, res, libraryItem)
  }

  /**
   * GET: /api/emails/new-books
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getNewBooksDigest(req, res) {
    const { run, coveredUntil, ...settings } = Database.emailSettings.newBooksDigest
    const recipients = await NewBooksDigestManager.getRecipients()
    res.json({
      settings,
      nextSendAt: getNextSendAt(settings),
      lastSentAt: coveredUntil,
      recipients: recipients.map((user) => ({ id: user.id, username: user.username, email: user.email }))
    })
  }

  /**
   * PATCH: /api/emails/new-books
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateNewBooksDigest(req, res) {
    const { error, values } = validateSettings(req.body, global.RouterBasePath)
    if (error) return res.status(400).send(error)

    const updateError = await NewBooksDigestManager.updateSettings(values)
    if (updateError) return res.status(400).send(updateError)

    const { run, coveredUntil, ...settings } = Database.emailSettings.newBooksDigest
    res.json({ settings, nextSendAt: getNextSendAt(settings) })
  }

  /**
   * GET: /api/emails/new-books/preview?user=:id
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async previewNewBooksDigest(req, res) {
    if (!Database.emailSettings.newBooksDigest.publicUrl) return res.status(400).send('Save the public address first')
    const user = await Database.userModel.getUserById(req.query.user)
    if (!user) return res.status(404).send('User not found')

    const { subject, html, bookCount } = await NewBooksDigestManager.preview(user)
    res.json({ subject, html, bookCount })
  }

  /**
   * POST: /api/emails/new-books/test
   * Send the email a user would get to the admin making the request
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async testNewBooksDigest(req, res) {
    if (!Database.emailSettings.newBooksDigest.publicUrl) return res.status(400).send('Save the public address first')
    const user = await Database.userModel.getUserById(req.body.user)
    if (!user) return res.status(404).send('User not found')

    const to = req.user.email || Database.emailSettings.testAddress || Database.emailSettings.fromAddress
    if (!to) return res.status(400).send('Your account has no email address')
    try {
      await NewBooksDigestManager.sendTest(user, to)
      res.json({ to })
    } catch (error) {
      Logger.error(`[EmailController] Failed to send new books test email`, error)
      res.status(400).send(error.message || 'Failed to send test email')
    }
  }

  /**
   * POST: /api/emails/new-books/send
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async sendNewBooksDigest(req, res) {
    if (!Database.emailSettings.newBooksDigest.publicUrl) return res.status(400).send('Save the public address first')
    try {
      res.json(await NewBooksDigestManager.startRun())
    } catch (error) {
      Logger.error(`[EmailController] Failed to send new books emails`, error)
      res.status(400).send(error.message || 'Failed to send emails')
    }
  }

  /**
   * GET/POST: /public/unsubscribe/new-books?user=:id&sig=:signature
   * Opening the link only shows a button, because mail scanners open links on their own.
   * Mail apps with a built-in unsubscribe button send the POST directly.
   *
   * @param {Request} req
   * @param {Response} res
   */
  async unsubscribeNewBooks(req, res) {
    const page = (status, body) =>
      res
        .status(status)
        .set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
        .send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bookfire emails</title></head><body style="font-family:Helvetica,Arial,sans-serif;max-width:480px;margin:60px auto;padding:0 16px;text-align:center">${body}</body></html>`)

    const user = isValidUnsubscribeSignature(req.query.user, req.query.sig, TokenManager.TokenSecret) ? await Database.userModel.getUserById(req.query.user) : null
    if (!user) return page(400, '<p>This unsubscribe link is not valid. You can turn the emails off on your Bookfire account page.</p>')

    if (req.method === 'POST') {
      if (user.setNewBooksEmail(false, true)) {
        await user.save()
        Logger.info(`[EmailController] User "${user.username}" unsubscribed from new books emails`)
      }
    }
    if (!user.newBooksEmail) return page(200, '<p>You are unsubscribed. Bookfire will not send you new book emails.</p>')
    page(200, '<p>Stop getting new book emails from Bookfire?</p><form method="post"><button type="submit" style="font-size:16px;padding:10px 20px">Unsubscribe</button></form>')
  }

  /**
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  adminMiddleware(req, res, next) {
    if (!req.user.isAdminOrUp) {
      return res.sendStatus(404)
    }

    next()
  }
}
module.exports = new EmailController()
