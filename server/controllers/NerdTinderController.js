const { Request, Response, NextFunction } = require('express')
const { Op } = require('sequelize')
const Path = require('path')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const Scanner = require('../scanner/Scanner')
const BookFinder = require('../finders/BookFinder')
const CoverManager = require('../managers/CoverManager')
const CacheManager = require('../managers/CacheManager')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

const MAX_BATCH_SIZE = 25
const COVER_EXTENSIONS = ['.jpeg', '.jpg', '.png', '.webp', '.jiff']

/** Search results per library item, so stepping to the next match doesn't search again */
const matchResultsCache = new Map()

function snapshotDir(libraryItemId) {
  return Path.posix.join(global.MetadataPath, 'nerd-tinder', libraryItemId)
}

/**
 * Cover files a match could overwrite or delete: the current cover and any cover.* where matched covers are saved
 *
 * @param {import('../models/LibraryItem')} li
 */
async function getCoverFilesAtRisk(li) {
  const paths = new Set()
  if (li.media.coverPath && (await fs.pathExists(li.media.coverPath))) paths.add(li.media.coverPath)
  const coverDir = CoverManager.getCoverDirectory(li)
  const files = (await fs.pathExists(coverDir)) ? await fs.readdir(coverDir) : []
  files.filter((file) => isCoverFileName(file)).forEach((file) => paths.add(Path.posix.join(coverDir, file)))
  return [...paths]
}

function isCoverFileName(file) {
  const ext = Path.extname(file).toLowerCase()
  return Path.basename(file, Path.extname(file)).toLowerCase() === 'cover' && COVER_EXTENSIONS.includes(ext)
}

/**
 * Save the book's metadata and cover files before its first match of a session, so it can be reverted
 *
 * @param {import('../models/LibraryItem')} li expanded
 */
async function writeSnapshot(li) {
  const book = li.media
  const dir = snapshotDir(li.id)
  await fs.remove(dir)
  await fs.ensureDir(dir)

  const coverFiles = []
  for (const [i, filePath] of (await getCoverFilesAtRisk(li)).entries()) {
    const backup = `cover-${i}${Path.extname(filePath)}`
    await fs.copy(filePath, Path.posix.join(dir, backup))
    coverFiles.push({ path: filePath, backup })
  }

  const snapshot = {
    search: { title: book.title, author: book.authorName, isbn: book.isbn, asin: book.asin },
    metadata: {
      title: book.title,
      subtitle: book.subtitle,
      publishedYear: book.publishedYear,
      publishedDate: book.publishedDate,
      publisher: book.publisher,
      description: book.description,
      isbn: book.isbn,
      asin: book.asin,
      language: book.language,
      explicit: !!book.explicit,
      abridged: !!book.abridged,
      narrators: [...(book.narrators || [])],
      genres: [...(book.genres || [])]
    },
    authors: (book.authors || []).map((au) => au.name),
    series: (book.series || []).map((se) => ({ name: se.name, sequence: se.bookSeries?.sequence || null })),
    tags: [...(book.tags || [])],
    coverPath: book.coverPath || null,
    coverDir: CoverManager.getCoverDirectory(li),
    coverFiles
  }
  await fs.writeFile(Path.posix.join(dir, 'snapshot.json'), JSON.stringify(snapshot))
  return snapshot
}

async function readSnapshot(libraryItemId) {
  try {
    return JSON.parse(await fs.readFile(Path.posix.join(snapshotDir(libraryItemId), 'snapshot.json'), 'utf8'))
  } catch (error) {
    return null
  }
}

/**
 * Put the book's cover files back the way the snapshot found them
 *
 * @param {import('../models/LibraryItem')} li expanded
 * @param {Object} snapshot
 * @returns {Promise<boolean>} true if anything changed
 */
async function restoreCover(li, snapshot) {
  let changed = false
  const originalPaths = snapshot.coverFiles.map((f) => f.path)

  // Covers downloaded by a match that weren't there before
  const files = (await fs.pathExists(snapshot.coverDir)) ? await fs.readdir(snapshot.coverDir) : []
  for (const file of files.filter((f) => isCoverFileName(f))) {
    const filePath = Path.posix.join(snapshot.coverDir, file)
    if (!originalPaths.includes(filePath)) {
      await fs.remove(filePath)
      changed = true
    }
  }

  for (const { path: filePath, backup } of snapshot.coverFiles) {
    const backupPath = Path.posix.join(snapshotDir(li.id), backup)
    if (!(await fs.pathExists(backupPath))) continue
    const current = (await fs.pathExists(filePath)) ? await fs.readFile(filePath) : null
    if (!current || !current.equals(await fs.readFile(backupPath))) {
      await fs.copy(backupPath, filePath, { overwrite: true })
      changed = true
    }
  }

  if ((li.media.coverPath || null) !== snapshot.coverPath) {
    li.media.coverPath = snapshot.coverPath
    changed = true
  }
  if (changed) {
    li.media.changed('coverPath', true)
    await li.media.save()
    await CacheManager.purgeCoverCache(li.id)
  }
  return changed
}

/**
 * Revert the book's details and cover to the snapshot
 *
 * @this {import('../routers/ApiRouter')}
 * @param {import('../models/LibraryItem')} li expanded
 * @param {Object} snapshot
 */
async function restoreSnapshot(li, snapshot) {
  const book = li.media
  let hasUpdates = await book.updateFromRequest({ metadata: { ...snapshot.metadata }, tags: [...snapshot.tags] })

  const seriesUpdateData = await book.updateSeriesFromRequest(snapshot.series, li.libraryId)
  if (seriesUpdateData?.seriesRemoved.length) await this.checkRemoveEmptySeries(seriesUpdateData.seriesRemoved.map((se) => se.id))
  seriesUpdateData?.seriesAdded.forEach((se) => Database.addSeriesToFilterData(li.libraryId, se.name, se.id))
  if (seriesUpdateData?.hasUpdates) hasUpdates = true

  const authorUpdateData = await book.updateAuthorsFromRequest(snapshot.authors, li.libraryId)
  if (authorUpdateData?.authorsRemoved.length) {
    await this.checkRemoveAuthorsWithNoBooks(authorUpdateData.authorsRemoved.map((au) => au.id))
    hasUpdates = true
  }
  if (authorUpdateData?.authorsAdded.length) {
    authorUpdateData.authorsAdded.forEach((au) => Database.addAuthorToFilterData(li.libraryId, au.name, au.id))
    hasUpdates = true
  }

  if (await restoreCover(li, snapshot)) hasUpdates = true

  if (hasUpdates) {
    li.changed('updatedAt', true)
    await li.save()
    await li.saveMetadataFile()
    SocketAuthority.libraryItemEmitter('item_updated', li)
  }
  return hasUpdates
}

async function getTinderBook(libraryItemId) {
  const li = await Database.libraryItemModel.getExpandedById(libraryItemId)
  return li?.mediaType === 'book' ? li : null
}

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
    // The session's match snapshots can no longer be reverted to
    await fs.remove(Path.posix.join(global.MetadataPath, 'nerd-tinder'))
    matchResultsCache.clear()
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
   * POST: /api/nerd-tinder/items/:id/match
   * Apply one result of a match search. Results come from searching the book's details as they were before its
   * first match this session, and each result is applied over those original details rather than the last match.
   *
   * Body: { provider: string, index?: number, fresh?: boolean (first match this session: take a new snapshot) }
   *
   * @this {import('../routers/ApiRouter')}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async matchItem(req, res) {
    const { provider, fresh } = req.body || {}
    const index = req.body?.index ?? 0
    if (!provider || typeof provider !== 'string') {
      return res.status(400).send('provider is required')
    }
    if (!Number.isInteger(index) || index < 0) {
      return res.status(400).send('index must be a non-negative integer')
    }
    const li = await getTinderBook(req.params.id)
    if (!li) return res.sendStatus(404)

    let snapshot = fresh ? null : await readSnapshot(li.id)
    if (!snapshot) {
      snapshot = await writeSnapshot(li)
      matchResultsCache.delete(li.id)
    }

    let cached = matchResultsCache.get(li.id)
    if (cached?.provider !== provider) {
      const { title, author, isbn, asin } = snapshot.search
      const results = await BookFinder.search(li, provider, title, author, isbn, asin, { maxFuzzySearches: 2 })
      cached = { provider, results }
      matchResultsCache.set(li.id, cached)
    }
    const matchCount = cached.results.length
    if (index >= matchCount) {
      return res.json({ warning: matchCount ? 'No more matches' : `No ${provider} match found`, matchCount })
    }

    await restoreSnapshot.call(this, li, snapshot)
    const matchData = JSON.parse(JSON.stringify(cached.results[index]))
    const matchResult = await Scanner.quickMatchLibraryItem(this, li, { provider, matchData, overrideCover: true, overrideDetails: true })

    const libraryNames = await getBookLibraryNames()
    res.json({
      item: toTinderItemJSON(await getTinderBook(li.id), libraryNames),
      index,
      matchCount,
      warning: matchResult.warning
    })
  }

  /**
   * POST: /api/nerd-tinder/items/:id/revert
   * Put the book's details and cover back to how they were before its first match this session
   *
   * @this {import('../routers/ApiRouter')}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async revertItem(req, res) {
    const li = await getTinderBook(req.params.id)
    if (!li) return res.sendStatus(404)
    const snapshot = await readSnapshot(li.id)
    if (!snapshot) {
      return res.status(404).send('No original details saved for this book')
    }
    const updated = await restoreSnapshot.call(this, li, snapshot)
    const libraryNames = await getBookLibraryNames()
    res.json({ item: toTinderItemJSON(await getTinderBook(li.id), libraryNames), updated })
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
