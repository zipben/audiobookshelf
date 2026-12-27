const Logger = require('../Logger')
const Database = require('../Database')
const AudiobookFetchManager = require('../managers/AudiobookFetchManager')

/**
 * @typedef RequestWithUser
 * @property {import('../models/User')} user
 *
 * @typedef {import('express').Request & RequestWithUser} RequestWithUserType
 * @typedef {import('express').Response} Response
 */

class AudiobookFetchController {
  /**
   * Admin only, and only when /config/audiobook-fetch.json exists
   */
  static middleware(req, res, next) {
    if (!req.user.isAdminOrUp) return res.sendStatus(403)
    if (!AudiobookFetchManager.enabled) return res.status(404).json({ error: 'Audiobook fetching is not configured' })
    next()
  }

  static async loadRequest(req, res) {
    const request = await Database.audiobookRequestModel.findByPk(req.params.id, {
      include: [{ model: Database.wishlistItemModel, as: 'wishlistItem' }]
    })
    if (!request) res.status(404).json({ error: 'Request not found' })
    return request
  }

  /**
   * GET: /api/audiobook-fetch/config
   * Which libraries use editions + fetching. Not behind the middleware so the wish list
   * page can ask without errors; returns enabled=false for non-admins.
   */
  static getConfig(req, res) {
    const enabled = AudiobookFetchManager.enabled && req.user.isAdminOrUp
    res.json({ enabled, libraryIds: enabled ? AudiobookFetchManager.config.libraryIds : [] })
  }

  /**
   * GET: /api/audiobook-fetch/editions?title=&author=
   * Audible editions to choose from
   */
  static async searchEditions(req, res) {
    const title = (req.query.title || '').toString().trim()
    const author = (req.query.author || '').toString().trim()
    if (!title) return res.status(400).json({ error: 'title is required' })
    try {
      res.json({ editions: await AudiobookFetchManager.searchEditions(title, author) })
    } catch (error) {
      Logger.error('[AudiobookFetchController] Edition search failed:', error)
      res.status(502).json({ error: 'Audible search failed' })
    }
  }

  /**
   * GET: /api/audiobook-fetch/requests
   */
  static async getRequests(req, res) {
    const requests = await Database.audiobookRequestModel.findAll()
    res.json({ requests: requests.map((r) => r.toJSONForClient()) })
  }

  /**
   * POST: /api/audiobook-fetch/requests
   * Choose the edition for a wish list item. Creates the wish list item when no
   * wishlistItemId is given; replaces the edition when the item already has one
   * (only while nothing is being fetched).
   *
   * body: { wishlistItemId?, libraryId?, edition, editionType }
   */
  static async setEdition(req, res) {
    const { wishlistItemId, libraryId, edition, editionType } = req.body || {}
    if (!edition?.title || !edition?.asin) return res.status(400).json({ error: 'An Audible edition is required' })
    if (!['reading', 'drama'].includes(editionType)) return res.status(400).json({ error: 'editionType must be reading or drama' })

    let wishlistItem
    if (wishlistItemId) {
      wishlistItem = await Database.wishlistItemModel.findByPk(wishlistItemId)
      if (!wishlistItem) return res.status(404).json({ error: 'Wish list item not found' })
    } else {
      if (!AudiobookFetchManager.isFetchLibrary(libraryId)) return res.status(400).json({ error: 'Library is not set up for audiobook fetching' })
      wishlistItem = await Database.wishlistItemModel.create({
        userId: req.user.id,
        libraryId,
        title: edition.title,
        author: edition.author || null,
        coverPath: edition.cover || null
      })
    }

    let request = await Database.audiobookRequestModel.findOne({ where: { wishlistItemId: wishlistItem.id } })
    if (request && !['wanted', 'failed'].includes(request.status)) {
      return res.status(409).json({ error: 'This book is already being fetched' })
    }
    const values = { asin: edition.asin, edition, editionType }
    if (request) await request.update(values)
    else request = await Database.audiobookRequestModel.create({ ...values, wishlistItemId: wishlistItem.id })

    // Keep the wish list row in step with the chosen edition
    await wishlistItem.update({ title: edition.title, author: edition.author || wishlistItem.author, coverPath: edition.cover || wishlistItem.coverPath })

    const withLibrary = await Database.wishlistItemModel.findByPk(wishlistItem.id, {
      include: [
        { model: Database.libraryModel, as: 'library', attributes: ['id', 'name', 'mediaType', 'icon'] },
        { model: Database.userModel, as: 'user', attributes: ['id', 'username', 'displayName'] }
      ]
    })
    Logger.info(`[AudiobookFetchController] ${req.user.username} chose ${editionType} edition ${edition.asin} for "${edition.title}"`)
    res.json({ wishlistItem: withLibrary.toJSON(), request: request.toJSONForClient() })
  }

  /**
   * PATCH: /api/audiobook-fetch/requests/:id
   * body: { editionType }
   */
  static async updateRequest(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    const { editionType } = req.body || {}
    if (!['reading', 'drama'].includes(editionType)) return res.status(400).json({ error: 'editionType must be reading or drama' })
    if (!['wanted', 'failed'].includes(request.status)) return res.status(409).json({ error: 'Cannot change while fetching' })
    await request.update({ editionType })
    res.json({ request: request.toJSONForClient() })
  }

  /**
   * POST: /api/audiobook-fetch/requests/:id/search
   */
  static async searchReleases(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    try {
      res.json(await AudiobookFetchManager.searchReleases(request))
    } catch (error) {
      Logger.error('[AudiobookFetchController] Release search failed:', error)
      res.status(502).json({ error: error.message })
    }
  }

  /**
   * POST: /api/audiobook-fetch/requests/:id/grab
   * body: { key } from the last search
   */
  static async grab(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    try {
      await AudiobookFetchManager.grab(request, String(req.body?.key ?? ''))
      res.json({ request: request.toJSONForClient() })
    } catch (error) {
      Logger.error('[AudiobookFetchController] Grab failed:', error)
      res.status(400).json({ error: error.message })
    }
  }

  /**
   * POST: /api/audiobook-fetch/requests/:id/retry
   */
  static async retry(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    try {
      await AudiobookFetchManager.retry(request)
      res.json({ request: request.toJSONForClient() })
    } catch (error) {
      res.status(400).json({ error: error.message })
    }
  }

  /**
   * POST: /api/audiobook-fetch/requests/:id/reset
   * Blocklist the current release and go back to "wanted"
   */
  static async reset(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    try {
      await AudiobookFetchManager.reset(request)
      res.json({ request: request.toJSONForClient() })
    } catch (error) {
      Logger.error('[AudiobookFetchController] Reset failed:', error)
      res.status(500).json({ error: error.message })
    }
  }
}

module.exports = AudiobookFetchController
