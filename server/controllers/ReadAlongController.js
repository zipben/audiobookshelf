const { Request, Response, NextFunction } = require('express')
const { Op } = require('sequelize')
const Logger = require('../Logger')
const Database = require('../Database')
const ReadAlongManager = require('../managers/ReadAlongManager')
const { findReadAlongMatches } = require('../utils/readAlongMatcher')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

const MAX_SUGGESTIONS = 10

/**
 * @param {import('../models/LibraryItem')} li with media
 */
function formatOf(li) {
  const book = li.media
  const hasAudio = !!book?.audioFiles?.some((af) => !af.exclude)
  const hasEpub = book?.ebookFile?.ebookFormat === 'epub'
  return { hasAudio, hasEpub }
}

/**
 * @param {import('../models/LibraryItem')} li with media
 */
function summarize(li) {
  return {
    id: li.id,
    libraryId: li.libraryId,
    title: li.media?.title || li.title,
    authorName: li.authorNamesFirstLast,
    ...formatOf(li)
  }
}

class ReadAlongController {
  constructor() {}

  /**
   * GET: /api/items/:id/readalong
   * Link status for the book page
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getStatus(req, res) {
    const link = ReadAlongManager.getLinkForItem(req.params.id)
    if (link) await ReadAlongManager.checkStale(link)

    let partner = null
    if (link) {
      const partnerId = link.audioLibraryItemId === req.params.id ? link.ebookLibraryItemId : link.audioLibraryItemId
      const partnerItem = partnerId === req.params.id ? req.libraryItem : await Database.libraryItemModel.getExpandedById(partnerId)
      // Hidden when the partner is in a library this user cannot open
      if (partnerItem && req.user.checkCanAccessLibraryItem(partnerItem)) partner = summarize(partnerItem)
    }
    const mediaProgress = req.user.getMediaProgress(req.libraryItem.media.id)

    res.json({
      link: link?.toJSON() || null,
      partner,
      canUndo: !!mediaProgress?.extraData?.readAlongPrev,
      ...formatOf(req.libraryItem)
    })
  }

  /**
   * GET: /api/items/:id/readalong/suggestions?q=
   * Books in the other format that could be linked to this one
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getSuggestions(req, res) {
    const { hasAudio } = formatOf(req.libraryItem)
    const query = String(req.query.q || req.libraryItem.media.title || '').trim()
    if (!query) return res.json({ results: [] })

    const like = { [Op.like]: `%${query}%` }
    const candidates = await Database.libraryItemModel.findAll({
      where: {
        id: { [Op.ne]: req.libraryItem.id },
        mediaType: 'book',
        isMissing: false,
        [Op.or]: [{ title: like }, { authorNamesFirstLast: like }]
      },
      include: { model: Database.bookModel, attributes: ['id', 'title', 'audioFiles', 'ebookFile'] },
      limit: 100
    })

    const lowerTitle = req.libraryItem.media.title?.toLowerCase()
    const results = candidates
      .filter((li) => {
        const format = formatOf(li)
        // An audiobook needs an EPUB partner and vice versa
        return (hasAudio ? format.hasEpub : format.hasAudio) && !ReadAlongManager.getLinkForItem(li.id)
      })
      .map(summarize)
      .sort((a, b) => Number(b.title?.toLowerCase() === lowerTitle) - Number(a.title?.toLowerCase() === lowerTitle))
      .slice(0, MAX_SUGGESTIONS)

    res.json({ results })
  }

  /**
   * POST: /api/items/:id/readalong
   * Link this book with another one ({ targetItemId }), or with itself when it has both audio and an EPUB
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async link(req, res) {
    const targetItemId = req.body?.targetItemId
    if (typeof targetItemId !== 'string') return res.status(400).send('targetItemId is required')

    let audioId = req.libraryItem.id
    let ebookId = targetItemId
    if (targetItemId !== req.libraryItem.id && !formatOf(req.libraryItem).hasAudio) {
      audioId = targetItemId
      ebookId = req.libraryItem.id
    }
    const result = await ReadAlongManager.link(audioId, ebookId, req.user)
    if (result.error) return res.status(result.statusCode || 500).send(result.error)
    res.json({ link: result.link.toJSON() })
  }

  /**
   * DELETE: /api/items/:id/readalong
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async unlink(req, res) {
    const link = ReadAlongManager.getLinkForItem(req.params.id)
    if (!link) return res.sendStatus(404)
    await ReadAlongManager.unlink(link)
    Logger.info(`[ReadAlongController] "${req.user.username}" removed read-along link ${link.id}`)
    res.sendStatus(200)
  }

  /**
   * POST: /api/items/:id/readalong/realign
   * Align again, e.g. after the files changed
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async realign(req, res) {
    const link = ReadAlongManager.getLinkForItem(req.params.id)
    if (!link) return res.sendStatus(404)
    if (['queued', 'aligning'].includes(link.status)) return res.status(409).send('Already aligning')
    if (ReadAlongManager.isQueueFull()) return res.status(429).send(`The read-along queue is full (${ReadAlongManager.queueLimit} books). Try again when one finishes.`)
    await link.update({ status: 'queued', progress: 0, error: null })
    await ReadAlongManager.submit(link, null, null, true)
    res.json({ link: link.toJSON() })
  }

  /**
   * POST: /api/items/:id/readalong/undo
   * Put this book back where it was before the last read-along jump
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async undo(req, res) {
    const mediaProgress = await ReadAlongManager.undoLastSync(req.user, req.params.id)
    if (!mediaProgress) return res.status(404).send('Nothing to undo')
    res.json({ mediaProgress: mediaProgress.getOldMediaProgress() })
  }

  /**
   * GET: /api/readalong/matches
   * Unlinked audiobooks that have a likely EPUB match, for the admin matching page
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getMatches(req, res) {
    const rows = await Database.libraryItemModel.findAll({
      where: { mediaType: 'book', isMissing: false, isInvalid: false },
      attributes: ['id', 'libraryId', 'mediaType', 'title', 'authorNamesFirstLast'],
      include: {
        model: Database.bookModel,
        attributes: [
          [Database.sequelize.literal('json_array_length(`book`.`audioFiles`)'), 'numAudioFiles'],
          [Database.sequelize.literal("json_extract(`book`.`ebookFile`, '$.ebookFormat')"), 'ebookFormat']
        ]
      }
    })
    const byId = new Map()
    const items = rows.map((li) => {
      const item = {
        id: li.id,
        libraryId: li.libraryId,
        title: li.title,
        authorNames: li.authorNamesFirstLast || '',
        hasAudio: li.media?.get('numAudioFiles') > 0,
        hasEpub: li.media?.get('ebookFormat') === 'epub'
      }
      byId.set(li.id, item)
      return item
    })

    const summary = (id) => {
      const { title, authorNames, libraryId } = byId.get(id)
      return { id, libraryId, title, authorName: authorNames }
    }
    const results = findReadAlongMatches(items, (id) => !!ReadAlongManager.getLinkForItem(id)).map((candidate) => ({
      ...summary(candidate.id),
      matches: candidate.matches.map((m) => ({ ...summary(m.id), score: m.score, sameItem: m.id === candidate.id }))
    }))
    res.json({ results, ...(await ReadAlongController.queueJSON()) })
  }

  /**
   * GET: /api/readalong/queue
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getQueue(req, res) {
    res.json(await ReadAlongController.queueJSON())
  }

  static async queueJSON() {
    const queue = ReadAlongManager.getQueue()
    const ids = [...new Set(queue.map((l) => l.audioLibraryItemId))]
    const items = ids.length ? await Database.libraryItemModel.findAll({ where: { id: ids }, attributes: ['id', 'title', 'authorNamesFirstLast'] }) : []
    const byId = new Map(items.map((li) => [li.id, li]))
    return {
      queueLimit: ReadAlongManager.queueLimit,
      alignerPaused: await ReadAlongManager.getAlignerPaused(),
      queue: queue.map((link) => ({
        ...link.toJSON(),
        title: byId.get(link.audioLibraryItemId)?.title || '',
        authorName: byId.get(link.audioLibraryItemId)?.authorNamesFirstLast || ''
      }))
    }
  }

  /**
   * POST: /api/readalong/pause and /api/readalong/resume
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async setPaused(req, res) {
    try {
      await ReadAlongManager.setAlignerPaused(req.path.endsWith('/pause'))
    } catch (error) {
      Logger.error('[ReadAlongController] Could not pause or resume the aligner', error)
      return res.status(502).send(`Could not reach the aligner: ${error.message}`)
    }
    res.json(await ReadAlongController.queueJSON())
  }

  /**
   * POST: /api/readalong/link
   * Link from the matching page ({ audioLibraryItemId, ebookLibraryItemId })
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async linkPair(req, res) {
    const { audioLibraryItemId, ebookLibraryItemId } = req.body || {}
    if (typeof audioLibraryItemId !== 'string' || typeof ebookLibraryItemId !== 'string') return res.status(400).send('audioLibraryItemId and ebookLibraryItemId are required')
    const result = await ReadAlongManager.link(audioLibraryItemId, ebookLibraryItemId, req.user)
    if (result.error) return res.status(result.statusCode || 500).send(result.error)
    res.json({ link: result.link.toJSON(), ...(await ReadAlongController.queueJSON()) })
  }

  /**
   * Admin only, for the routes that are not about one item
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  adminMiddleware(req, res, next) {
    if (!req.user.isAdminOrUp) {
      Logger.warn(`[ReadAlongController] Non-admin user "${req.user.username}" attempted to open read-along matching`)
      return res.sendStatus(403)
    }
    next()
  }

  /**
   * Loads req.libraryItem; changes to links are admin only
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  async middleware(req, res, next) {
    const libraryItem = await Database.libraryItemModel.getExpandedById(req.params.id)
    if (!libraryItem?.media) return res.sendStatus(404)
    if (!req.user.checkCanAccessLibraryItem(libraryItem)) return res.sendStatus(403)
    if (libraryItem.mediaType !== 'book') return res.status(400).send('Only books can be linked')

    // Everyone with access sees a link's status and can undo their own sync; linking (and the
    // search for a partner, which looks across all libraries) is for admins
    const userAction = (req.method === 'GET' && !req.path.endsWith('/suggestions')) || req.path.endsWith('/undo')
    if (!userAction && !req.user.isAdminOrUp) {
      Logger.warn(`[ReadAlongController] Non-admin user "${req.user.username}" attempted to change a read-along link`)
      return res.sendStatus(403)
    }
    req.libraryItem = libraryItem
    next()
  }
}
module.exports = new ReadAlongController()
