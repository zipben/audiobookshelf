const { Request, Response, NextFunction } = require('express')
const { Op } = require('sequelize')
const Logger = require('../Logger')
const Database = require('../Database')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

const MAX_BATCH_SIZE = 25

/**
 * Compact book shape for the swipe card and review list
 *
 * @param {import('../models/LibraryItem')} li expanded
 * @param {Object<string, string>} libraryNames
 */
function toTinderItemJSON(li, libraryNames) {
  const book = li.media
  return {
    id: li.id,
    libraryId: li.libraryId,
    libraryName: libraryNames[li.libraryId] || '',
    relPath: li.relPath,
    updatedAt: li.updatedAt?.valueOf?.() || null,
    media: {
      title: book.title,
      subtitle: book.subtitle,
      authors: (book.authors || []).map((au) => au.name),
      series: (book.series || []).map((se) => (se.bookSeries?.sequence ? `${se.name} #${se.bookSeries.sequence}` : se.name)),
      description: book.description,
      publishedYear: book.publishedYear,
      hasCover: !!book.coverPath,
      duration: book.duration || 0,
      numAudioFiles: book.includedAudioFiles?.length || 0,
      ebookFormat: book.ebookFile?.ebookFormat || null
    }
  }
}

/**
 * @returns {Promise<Object<string, string>>} library id -> name for book libraries
 */
async function getBookLibraryNames() {
  const libraries = await Database.libraryModel.findAll({ where: { mediaType: 'book' }, attributes: ['id', 'name'] })
  const libraryNames = {}
  libraries.forEach((lib) => (libraryNames[lib.id] = lib.name))
  return libraryNames
}

class NerdTinderController {
  constructor() {}

  /**
   * POST: /api/nerd-tinder/random
   * A random batch of books the session hasn't seen yet
   *
   * Body: { libraryId?: string (omit for every book library), excludeIds?: string[], count?: number }
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async random(req, res) {
    const { libraryId, excludeIds, count } = req.body || {}
    if (excludeIds !== undefined && (!Array.isArray(excludeIds) || excludeIds.some((id) => typeof id !== 'string'))) {
      return res.status(400).send('excludeIds must be an array of ids')
    }
    const limit = Math.min(Math.max(parseInt(count) || 10, 1), MAX_BATCH_SIZE)

    const libraryNames = await getBookLibraryNames()
    if (libraryId && !libraryNames[libraryId]) {
      return res.status(404).send('Book library not found')
    }

    const idConditions = [
      // Books kept in an earlier completed session never come round again
      Database.sequelize.literal('`libraryItem`.`id` NOT IN (SELECT `libraryItemId` FROM `nerdTinderKeptItems`)')
    ]
    if (excludeIds?.length) {
      idConditions.push({ id: { [Op.notIn]: excludeIds } })
    }
    const where = {
      mediaType: 'book',
      libraryId: libraryId || Object.keys(libraryNames),
      isMissing: false,
      [Op.and]: idConditions
    }

    const remaining = await Database.libraryItemModel.count({ where })
    const picked = await Database.libraryItemModel.findAll({
      where,
      attributes: ['id'],
      order: Database.sequelize.random(),
      limit
    })

    const expandedItems = picked.length ? await Database.libraryItemModel.findAllExpandedWhere({ id: picked.map((li) => li.id) }) : []
    const byId = {}
    expandedItems.forEach((li) => (byId[li.id] = li))

    const items = picked
      .map((li) => byId[li.id])
      .filter(Boolean)
      .map((li) => toTinderItemJSON(li, libraryNames))

    res.json({ items, remaining })
  }

  /**
   * POST: /api/nerd-tinder/complete
   * Finish a session: flag the kept books so future sessions skip them
   *
   * Body: { keptIds: string[] }
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async complete(req, res) {
    const { keptIds } = req.body || {}
    if (!Array.isArray(keptIds) || keptIds.some((id) => typeof id !== 'string')) {
      return res.status(400).send('keptIds must be an array of ids')
    }

    // Only flag books that still exist, so the foreign key can't fail on a book deleted mid-session
    const existing = keptIds.length ? await Database.libraryItemModel.findAll({ where: { id: [...new Set(keptIds)] }, attributes: ['id'] }) : []
    if (existing.length) {
      await Database.nerdTinderKeptItemModel.bulkCreate(
        existing.map((li) => ({ libraryItemId: li.id, userId: req.user.id })),
        { ignoreDuplicates: true }
      )
    }
    const flaggedCount = await Database.nerdTinderKeptItemModel.count()
    Logger.info(`[NerdTinderController] "${req.user.username}" completed a session keeping ${existing.length} book(s); ${flaggedCount} flagged in total`)
    res.json({ flagged: existing.length, flaggedCount })
  }

  /**
   * GET: /api/nerd-tinder/kept
   * How many books are flagged as kept
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getKeptCount(req, res) {
    res.json({ flaggedCount: await Database.nerdTinderKeptItemModel.count() })
  }

  /**
   * DELETE: /api/nerd-tinder/kept
   * Clear every kept flag so all books can come up again
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async clearKept(req, res) {
    const cleared = await Database.nerdTinderKeptItemModel.destroy({ where: {} })
    Logger.info(`[NerdTinderController] "${req.user.username}" cleared ${cleared} kept flag(s)`)
    res.json({ cleared })
  }

  /**
   * GET: /api/nerd-tinder/series-books/:id
   * Every other book in any series this library item belongs to
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async seriesBooks(req, res) {
    const libraryItem = await Database.libraryItemModel.findOne({ where: { id: req.params.id, mediaType: 'book' }, attributes: ['id', 'mediaId'] })
    if (!libraryItem) {
      return res.sendStatus(404)
    }

    const bookSeries = await Database.bookSeriesModel.findAll({ where: { bookId: libraryItem.mediaId }, attributes: ['seriesId'] })
    if (!bookSeries.length) {
      return res.json({ series: [], items: [] })
    }
    const seriesIds = bookSeries.map((bs) => bs.seriesId)
    const series = await Database.seriesModel.findAll({ where: { id: seriesIds }, attributes: ['id', 'name'] })

    const siblings = await Database.bookSeriesModel.findAll({
      where: { seriesId: seriesIds, bookId: { [Op.ne]: libraryItem.mediaId } },
      attributes: ['bookId']
    })
    const siblingBookIds = [...new Set(siblings.map((bs) => bs.bookId))]
    const expandedItems = siblingBookIds.length ? await Database.libraryItemModel.findAllExpandedWhere({ mediaId: siblingBookIds, mediaType: 'book' }) : []

    const libraryNames = await getBookLibraryNames()
    res.json({
      series: series.map((se) => se.name),
      items: expandedItems.map((li) => toTinderItemJSON(li, libraryNames))
    })
  }

  /**
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  middleware(req, res, next) {
    if (!req.user.isAdminOrUp) {
      Logger.warn(`[NerdTinderController] Non-admin user "${req.user.username}" attempted to access nerd tinder`)
      return res.sendStatus(403)
    }
    next()
  }
}
module.exports = new NerdTinderController()
