const Logger = require('../Logger')
const Database = require('../Database')
const { Op } = require('sequelize')
const AudiobookFetchManager = require('../managers/AudiobookFetchManager')
const WishlistController = require('./WishlistController')

/**
 * @typedef RequestWithUser
 * @property {import('../models/User')} user
 *
 * @typedef {import('express').Request & RequestWithUser} RequestWithUserType
 * @typedef {import('express').Response} Response
 */

class AudiobookFetchController {
  /**
   * Admin only, and only when /config/audiobook-fetch.json exists (searching for and grabbing releases)
   */
  static middleware(req, res, next) {
    if (!req.user.isAdminOrUp) return res.sendStatus(403)
    if (!AudiobookFetchManager.enabled) return res.status(404).json({ error: 'Audiobook fetching is not configured' })
    next()
  }

  /**
   * Any user (choosing an Audible edition when adding an audiobook to the wish list)
   */
  static configuredMiddleware(req, res, next) {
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
   * enabled: Audible editions can be chosen (any user); canFetch: releases can be searched/grabbed (admins).
   * Not behind a middleware so the wish list page can always ask.
   */
  static async getConfig(req, res) {
    const enabled = AudiobookFetchManager.enabled
    const json = { enabled, canFetch: enabled && req.user.isAdminOrUp, libraryIds: enabled ? AudiobookFetchManager.config.libraryIds : [] }
    if (json.canFetch) {
      // Where feed ebooks may go: libraries that hold more ebooks than audiobooks
      try {
        const [rows] = await Database.sequelize.query(`
          SELECT li.libraryId,
                 SUM(b.ebookFile IS NOT NULL) AS ebooks,
                 SUM(COALESCE(json_array_length(b.audioFiles), 0) > 0) AS audiobooks
          FROM libraryItems li JOIN books b ON li.mediaType = 'book' AND li.mediaId = b.id
          WHERE li.isMissing = 0
          GROUP BY li.libraryId`)
        json.ebookLibraryIds = rows.filter((r) => r.ebooks > r.audiobooks).map((r) => r.libraryId)
        json.nonEmptyLibraryIds = rows.map((r) => r.libraryId)
      } catch (error) {
        Logger.error('[AudiobookFetchController] Ebook library lookup failed:', error)
      }
    }
    res.json(json)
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
    let where = {}
    if (!req.user.isAdminOrUp) {
      const ownItems = await Database.wishlistItemModel.findAll({ where: { userId: req.user.id }, attributes: ['id'] })
      where = { wishlistItemId: ownItems.map((i) => i.id) }
    }
    const requests = await Database.audiobookRequestModel.findAll({ where })
    res.json({ requests: requests.map((r) => r.toJSONForClient()) })
  }

  /**
   * POST: /api/audiobook-fetch/requests
   * Choose the edition for a wish list item. Creates the wish list item when no
   * wishlistItemId is given; replaces the edition when the item already has one
   * (only while nothing is being fetched). In a library without fetching the item is
   * added with the edition's title/author/cover and no request.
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
      if (wishlistItem.userId !== req.user.id && !req.user.isAdminOrUp) return res.sendStatus(403)
    } else {
      const library = libraryId ? await Database.libraryModel.findByPk(libraryId) : null
      if (!library) return res.status(400).json({ error: 'Choose a library' })
      if (!req.user.checkCanAccessLibrary(libraryId)) return res.status(403).json({ error: `Access denied to library "${library.name}"` })
      wishlistItem = await Database.wishlistItemModel.findOne({ where: { userId: req.user.id, libraryId, title: edition.title } })
      if (!wishlistItem) {
        wishlistItem = await Database.wishlistItemModel.create({
          userId: req.user.id,
          libraryId,
          title: edition.title,
          author: edition.author || null,
          coverPath: edition.cover || null
        })
      }
    }

    const include = [
      { model: Database.libraryModel, as: 'library', attributes: ['id', 'name', 'mediaType', 'icon'] },
      { model: Database.userModel, as: 'user', attributes: ['id', 'username', 'displayName'] }
    ]
    if (!AudiobookFetchManager.isFetchLibrary(wishlistItem.libraryId)) {
      // No fetching here: a plain wish list entry is all there is
      const plain = await Database.wishlistItemModel.findByPk(wishlistItem.id, { include })
      return res.json({ wishlistItem: plain.toJSON(), request: null })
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

    const withLibrary = await Database.wishlistItemModel.findByPk(wishlistItem.id, { include })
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
   * POST: /api/audiobook-fetch/requests/:id/extras/import
   * File the other books of a collection, each as its own book
   */
  static async importExtras(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    try {
      const result = await AudiobookFetchManager.importExtras(request)
      res.json({ request: request.toJSONForClient(), ...result })
    } catch (error) {
      Logger.error('[AudiobookFetchController] Import of extras failed:', error)
      res.status(400).json({ error: error.message })
    }
  }

  /**
   * POST: /api/audiobook-fetch/requests/:id/extras/discard
   */
  static async discardExtras(req, res) {
    const request = await AudiobookFetchController.loadRequest(req, res)
    if (!request) return
    try {
      await AudiobookFetchManager.discardExtras(request)
      res.json({ request: request.toJSONForClient() })
    } catch (error) {
      res.status(400).json({ error: error.message })
    }
  }

  /**
   * GET: /api/audiobook-fetch/feed?q=&showOwned=1&showForeign=1&showDismissed=1
   * Newest uploads from the feed indexers, with an "already in a library" check
   */
  static async getFeed(req, res) {
    const where = { kind: req.query.kind === 'ebook' ? 'ebook' : 'audio' }
    if (req.query.showForeign !== '1') where.language = 'en'
    if (req.query.showDismissed !== '1') where.dismissed = false
    const q = (req.query.q || '').toString().trim()
    if (q) where.name = { [Op.like]: `%${q}%` }
    const rows = await Database.audiobookFeedItemModel.findAll({ where, order: [['publishedAt', 'DESC']], limit: 500 })
    const items = rows.map((r) => r.toJSONForClient())
    try {
      const probes = items.map((i) => ({ title: i.bookTitle, author: i.author }))
      await WishlistController.attachLibraryMatches(probes, req.user)
      // Owning the book in the other format does not count (an audiobook does not hide the ebook)
      const hasFormat = (m) => (where.kind === 'ebook' ? m.hasEbook : m.hasAudio)
      items.forEach((i, n) => (i.libraryMatches = (probes[n].libraryMatches || []).filter(hasFormat)))
    } catch (error) {
      Logger.error('[AudiobookFetchController] Feed library match failed:', error)
    }
    const visible = req.query.showOwned === '1' ? items : items.filter((i) => !i.libraryMatches?.length)
    res.json({
      items: visible,
      hiddenOwned: items.length - visible.length,
      feedCheckedAt: AudiobookFetchManager.state.feedCheckedAt || null,
      feedSeenAt: AudiobookFetchManager.state.feedSeenAt || null,
      checking: AudiobookFetchManager.feedChecking
    })
  }

  /**
   * GET: /api/audiobook-fetch/feed/count
   * New (English, not dismissed) uploads since the feed page was last opened
   */
  static async getFeedCount(req, res) {
    const seenAt = AudiobookFetchManager.state.feedSeenAt
    const where = { language: 'en', dismissed: false }
    if (seenAt) where.createdAt = { [Op.gt]: new Date(seenAt) }
    res.json({ count: await Database.audiobookFeedItemModel.count({ where }) })
  }

  /**
   * POST: /api/audiobook-fetch/feed/seen
   */
  static async markFeedSeen(req, res) {
    await AudiobookFetchManager.saveState({ feedSeenAt: new Date().toISOString() })
    res.json({ feedSeenAt: AudiobookFetchManager.state.feedSeenAt })
  }

  /**
   * POST: /api/audiobook-fetch/feed/check
   * Check the feeds now (runs in the background; AudioBook Bay takes ~1 min)
   */
  static checkFeed(req, res) {
    AudiobookFetchManager.checkFeed()
    res.json({ checking: true })
  }

  /**
   * POST: /api/audiobook-fetch/feed/:id/dismiss  body: { dismissed: true|false }
   */
  static async dismissFeedItem(req, res) {
    const item = await Database.audiobookFeedItemModel.findByPk(req.params.id)
    if (!item) return res.status(404).json({ error: 'Not found' })
    await item.update({ dismissed: req.body?.dismissed !== false })
    res.json({ item: item.toJSONForClient() })
  }

  /**
   * POST: /api/audiobook-fetch/feed/:id/grab  body: { requestId }
   * Grab this upload for a request whose edition was just chosen
   */
  static async grabFeedItem(req, res) {
    const item = await Database.audiobookFeedItemModel.findByPk(req.params.id)
    if (!item) return res.status(404).json({ error: 'Not found' })
    const request = await Database.audiobookRequestModel.findByPk(req.body?.requestId)
    if (!request) return res.status(404).json({ error: 'Request not found' })
    try {
      await AudiobookFetchManager.grabFeedItem(request, item)
      res.json({ item: item.toJSONForClient(), request: request.toJSONForClient() })
    } catch (error) {
      Logger.error('[AudiobookFetchController] Feed grab failed:', error)
      res.status(400).json({ error: error.message })
    }
  }

  /**
   * POST: /api/audiobook-fetch/feed/:id/grab-ebook  body: { libraryId }
   * Grab an ebook upload into the chosen library
   */
  static async grabFeedEbook(req, res) {
    const item = await Database.audiobookFeedItemModel.findByPk(req.params.id)
    if (!item) return res.status(404).json({ error: 'Not found' })
    try {
      await AudiobookFetchManager.grabEbook(item, req.body?.libraryId)
      res.json({ item: item.toJSONForClient() })
    } catch (error) {
      Logger.error('[AudiobookFetchController] Ebook grab failed:', error)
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
