const { Op } = require('sequelize')
const cron = require('../libs/nodeCron')
const Logger = require('../Logger')
const Database = require('../Database')
const EmailManager = require('./EmailManager')
const TokenManager = require('../auth/TokenManager')
const { getNextSendAt, getFollowingSendDate, getUnsubscribeSignature, getSectionsForUser, renderDigest } = require('../utils/newBooksDigest')

const DAY = 24 * 60 * 60 * 1000
const RETRY_DELAY = 60 * 60 * 1000
const MAX_ATTEMPTS = 3

/**
 * Emails users a list of the books recently added to the libraries they can access.
 * Settings are in Database.emailSettings.newBooksDigest. Users are opted in by an admin.
 */
class NewBooksDigestManager {
  constructor() {
    this.emailManager = new EmailManager()
    this.cronTask = null
    this.sending = false
    /** Don't contact the mail server again before this time */
    this.retryAt = 0
  }

  /** @returns {import('../utils/newBooksDigest').NewBooksDigestSettings} */
  get settings() {
    return Database.emailSettings.newBooksDigest
  }

  get baseUrl() {
    return `${this.settings.publicUrl}${global.RouterBasePath || ''}`
  }

  init() {
    // Checking every minute also catches up on a send that was missed while the server was down
    this.cronTask = cron.schedule('* * * * *', () => this.tick())
    Logger.info(`[NewBooksDigestManager] Initialized (${this.settings.enabled ? `next email ${this.settings.nextSendDate} ${this.settings.sendTime} ${this.settings.timeZone}` : 'disabled'})`)
  }

  save() {
    return Database.updateSetting(Database.emailSettings)
  }

  async tick(now = Date.now()) {
    if (this.sending || now < this.retryAt) return
    try {
      if (this.settings.run) {
        await this.processRun(now)
      } else if (this.settings.enabled && this.settings.publicUrl) {
        const nextSendAt = getNextSendAt(this.settings)
        if (nextSendAt && nextSendAt <= now) await this.startRun(now)
      }
    } catch (error) {
      this.retryAt = now + RETRY_DELAY
      Logger.error(`[NewBooksDigestManager] Failed to send new books emails, retrying in an hour`, error)
    }
  }

  /** @returns {Promise<import('../models/User')[]>} */
  async getRecipients() {
    const users = await Database.userModel.findAll({ order: [['createdAt', 'ASC']] })
    return users.filter((user) => user.isActive && user.email && user.newBooksEmail)
  }

  /**
   * Books added in a time range, newest first
   *
   * @param {number} since - exclusive
   * @param {number} until - inclusive
   */
  async getNewBooks(since, until) {
    const libraries = (await Database.libraryModel.findAll({ order: [['displayOrder', 'ASC']] })).filter((library) => library.mediaType === 'book' && !this.settings.excludedLibraryIds.includes(library.id))

    const libraryItems = await Database.libraryItemModel.findAll({
      where: {
        libraryId: libraries.map((library) => library.id),
        mediaType: 'book',
        isMissing: { [Op.not]: true },
        isInvalid: { [Op.not]: true },
        createdAt: { [Op.gt]: new Date(since), [Op.lte]: new Date(until) }
      },
      include: {
        model: Database.bookModel,
        attributes: ['id', 'title', 'description', 'explicit', 'tags', 'coverPath', 'duration', 'ebookFile'],
        include: [
          { model: Database.authorModel, attributes: ['id', 'name'], through: { attributes: ['createdAt'] } },
          { model: Database.seriesModel, attributes: ['id', 'name'], through: { attributes: ['sequence', 'createdAt'] } }
        ]
      },
      order: [
        ['createdAt', 'DESC'],
        [Database.bookModel, Database.authorModel, Database.bookAuthorModel, 'createdAt', 'ASC'],
        [Database.bookModel, Database.seriesModel, 'bookSeries', 'createdAt', 'ASC']
      ]
    })
    return { libraries, libraryItems }
  }

  getUnsubscribeUrl(user) {
    return `${this.baseUrl}/public/unsubscribe/new-books?user=${user.id}&sig=${getUnsubscribeSignature(user.id, TokenManager.TokenSecret)}`
  }

  buildForUser(user, { libraries, libraryItems }, since, until, unsubscribeUrl) {
    return renderDigest({
      sections: getSectionsForUser(user, libraryItems, libraries),
      since,
      until,
      timeZone: this.settings.timeZone,
      baseUrl: this.baseUrl,
      unsubscribeUrl
    })
  }

  /**
   * The email a user would get for the last interval, whether or not they are opted in
   *
   * @param {import('../models/User')} user
   */
  async preview(user) {
    const until = Date.now()
    const since = until - this.settings.intervalDays * DAY
    return this.buildForUser(user, await this.getNewBooks(since, until), since, until, null)
  }

  getFrom() {
    const from = Database.emailSettings.fromAddress
    return from && !from.includes('<') ? { name: 'Bookfire', address: from } : from
  }

  /**
   * Send a user's preview to another address
   */
  async sendTest(user, to) {
    const { subject, html, text } = await this.preview(user)
    await this.emailManager.getTransporter().sendMail({ from: this.getFrom(), to, subject: `[Test] ${subject}`, html, text })
    Logger.info(`[NewBooksDigestManager] Sent test email with the books for user "${user.username}"`)
  }

  /**
   * Send to everyone opted in. Books already covered by an earlier digest are not repeated.
   *
   * @returns {Promise<{ sent: number, skipped: number, failed: number }>}
   */
  async startRun(now = Date.now()) {
    if (this.sending || this.settings.run) throw new Error('New books emails are already being sent')
    this.sending = true
    try {
      // Nothing is marked as covered until the mail server is known to work
      await this.emailManager.getTransporter().verify()

      const recipients = await this.getRecipients()
      const { settings } = this
      settings.run = {
        since: settings.coveredUntil || now - settings.intervalDays * DAY,
        until: now,
        remaining: recipients.map((user) => user.id),
        attempts: 0
      }
      settings.coveredUntil = now
      if (settings.nextSendDate) settings.nextSendDate = getFollowingSendDate(settings, now)
      await this.save()
    } finally {
      this.sending = false
    }
    return this.processRun(now)
  }

  /**
   * Send to the users left in the current run. Each user is removed as soon as they are done,
   * so a restart continues with the rest.
   */
  async processRun(now = Date.now()) {
    const { run } = this.settings
    const result = { sent: 0, skipped: 0, failed: 0 }
    this.sending = true
    try {
      const books = await this.getNewBooks(run.since, run.until)
      const transporter = this.emailManager.getTransporter()

      for (const userId of [...run.remaining]) {
        // Turning the emails off stops a send that is in progress
        if (this.settings.run !== run) return result

        // Loaded again here because access or the opt-in may have changed since the run started
        const user = await Database.userModel.findByPk(userId)
        const wanted = user?.isActive && user.email && user.newBooksEmail
        const unsubscribeUrl = wanted ? this.getUnsubscribeUrl(user) : null
        const email = wanted ? this.buildForUser(user, books, run.since, run.until, unsubscribeUrl) : null

        if (email?.bookCount) {
          try {
            await transporter.sendMail({
              from: this.getFrom(),
              to: user.email,
              subject: email.subject,
              html: email.html,
              text: email.text,
              headers: {
                'List-Unsubscribe': `<${unsubscribeUrl}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
              }
            })
          } catch (error) {
            result.failed++
            Logger.error(`[NewBooksDigestManager] Failed to email user "${user.username}"`, error)
            continue
          }
          result.sent++
          Logger.info(`[NewBooksDigestManager] Emailed ${email.bookCount} new books to user "${user.username}"`)
        } else {
          result.skipped++
        }
        run.remaining = run.remaining.filter((id) => id !== userId)
        await this.save()
      }

      if (this.settings.run !== run) return result

      run.attempts++
      if (!run.remaining.length || run.attempts >= MAX_ATTEMPTS) {
        if (run.remaining.length) Logger.error(`[NewBooksDigestManager] Giving up on ${run.remaining.length} user(s) after ${MAX_ATTEMPTS} attempts`)
        this.settings.run = null
      } else {
        this.retryAt = now + RETRY_DELAY
      }
      await this.save()
      Logger.info(`[NewBooksDigestManager] New books emails: ${result.sent} sent, ${result.skipped} skipped, ${result.failed} failed`)
      return result
    } finally {
      this.sending = false
    }
  }

  /**
   * @param {Partial<import('../utils/newBooksDigest').NewBooksDigestSettings>} values - already validated
   * @returns {Promise<string|null>} error message
   */
  async updateSettings(values, now = Date.now()) {
    const updated = { ...this.settings, ...values }
    if (updated.enabled) {
      if (!updated.publicUrl) return 'Enter the public address first'
      const nextSendAt = getNextSendAt(updated)
      if (!nextSendAt) return 'Choose a date for the next email'
      if (nextSendAt <= now) return 'The next email must be in the future'
    }
    if (updated.enabled && !this.settings.enabled && updated.coveredUntil < now - updated.intervalDays * DAY) {
      // Off for a while: start with a normal interval instead of everything since the last email
      updated.coveredUntil = null
    }
    if (!updated.enabled && this.settings.enabled) updated.run = null

    Database.emailSettings.newBooksDigest = updated
    this.retryAt = 0
    await this.save()
    return null
  }
}
module.exports = new NewBooksDigestManager()
