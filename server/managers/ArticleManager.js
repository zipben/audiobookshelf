const Path = require('path')
const uuidv4 = require('uuid').v4
const fs = require('../libs/fsExtra')
const cron = require('../libs/nodeCron')
const Logger = require('../Logger')
const Database = require('../Database')
const Watcher = require('../Watcher')
const SocketAuthority = require('../SocketAuthority')
const LibraryItemScanner = require('../scanner/LibraryItemScanner')
const { sanitizeFilename } = require('../utils/fileUtils')
const { normalizeUrl, fetchUrl, decodeText, describeFetchError } = require('../utils/articles/fetch')
const { parseFeed } = require('../utils/articles/feed')
const { captureArticle } = require('../utils/articles/capture')
const { buildSidecarOpf } = require('../utils/articles/epub')

const FEED_CHECK_SCHEDULE = '17 * * * *' // hourly
const MAX_FEED_FAILURES = 5
const MAX_NEW_PER_CHECK = 20
const MAX_NAME_LENGTH = 120

class ArticleError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function safeNormalize(url) {
  try {
    return url ? normalizeUrl(url) : null
  } catch {
    return null
  }
}

function folderName(str) {
  let name = sanitizeFilename(String(str || '').replace(/\s+/g, ' ').trim()) || ''
  if (name.length > MAX_NAME_LENGTH) name = name.slice(0, MAX_NAME_LENGTH).trim()
  return name.replace(/[. ]+$/, '')
}

class ArticleManager {
  constructor() {
    /** serial capture queue so feeds can't flood the server */
    this.queue = Promise.resolve()
    this.cronTask = null
    this.checkingFeeds = false
    /** @type {Set<string>} feed ids currently being checked */
    this.feedsInProgress = new Set()
  }

  static MAX_FEED_FAILURES = MAX_FEED_FAILURES

  init() {
    this.cronTask = cron.schedule(FEED_CHECK_SCHEDULE, () => this.checkAllFeeds())
    Logger.info(`[ArticleManager] Feed checks scheduled "${FEED_CHECK_SCHEDULE}"`)
  }

  enqueue(fn) {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  /**
   * @param {string} libraryId
   * @returns {Promise<import('../models/Library')>}
   */
  async getArticlesLibrary(libraryId) {
    const library = await Database.libraryModel.findByIdWithFolders(libraryId)
    if (!library) throw new ArticleError('Library not found', 404)
    if (!library.settings?.articlesLibrary) throw new ArticleError('Not an Articles library')
    if (!library.libraryFolders?.length) throw new ArticleError('Library has no folders')
    return library
  }

  /**
   * Pick a free directory Site/Author/Title (or Site/Title when there is no byline)
   */
  async chooseDirectory(folder, { site, author, title, published }) {
    const siteName = folderName(site) || 'Articles'
    const authorName = folderName(author)
    const titleName = folderName(title) || 'Untitled'
    const parts = [folder.path, siteName]
    if (authorName && authorName.toLowerCase() !== siteName.toLowerCase()) parts.push(authorName)
    const base = Path.join(...parts, titleName)
    if (!(await fs.pathExists(base))) return base
    const date = published && !isNaN(new Date(published)) ? new Date(published).toISOString().slice(0, 10) : null
    if (date && !(await fs.pathExists(`${base} (${date})`))) return `${base} (${date})`
    for (let n = 2; ; n++) {
      if (!(await fs.pathExists(`${base} (${n})`))) return `${base} (${n})`
    }
  }

  /**
   * Write files into a new item directory and scan it in
   *
   * @param {import('../models/Library')} library
   * @param {string} dir
   * @param {{name:string, data?:Buffer|string, mv?:Function}[]} files
   * @returns {Promise<import('../models/LibraryItem')>}
   */
  async writeAndScan(library, dir, files) {
    const folder = library.libraryFolders[0]
    Watcher.addIgnoreDir(dir)
    try {
      await fs.ensureDir(dir)
      for (const file of files) {
        const target = Path.join(dir, file.name)
        if (file.mv) await file.mv(target)
        else await fs.writeFile(target, file.data)
      }
      const libraryItem = await LibraryItemScanner.scanPotentialNewLibraryItem(dir, library, folder, false)
      if (!libraryItem) throw new ArticleError('Files were saved but the scan did not create an item - run a library scan', 500)
      SocketAuthority.libraryItemEmitter('item_added', libraryItem)
      return libraryItem
    } catch (error) {
      // Don't leave a half-written folder behind for the next library scan to pick up
      if (!(error instanceof ArticleError) || error.status !== 500) await fs.remove(dir).catch(() => {})
      throw error
    } finally {
      Watcher.removeIgnoreDir(dir)
    }
  }

  async libraryItemExists(libraryItemId) {
    if (!libraryItemId) return false
    return !!(await Database.libraryItemModel.count({ where: { id: libraryItemId } }))
  }

  /**
   * Capture one article URL into an Articles library.
   * Returns the existing item if the URL was already captured.
   *
   * @param {string} libraryId
   * @param {string} rawUrl
   * @param {{feed?:import('../models/ArticleFeed'), entry?:Object, source?:import('../models/ArticleSource')}} [options]
   * @returns {Promise<{libraryItem: import('../models/LibraryItem')|null, libraryItemId: string, existing: boolean}>}
   */
  async captureUrl(libraryId, rawUrl, options = {}) {
    const library = await this.getArticlesLibrary(libraryId)
    let url
    try {
      url = normalizeUrl(rawUrl)
    } catch (error) {
      throw new ArticleError(error.message)
    }

    const sourceModel = Database.articleSourceModel
    const existing = await sourceModel.findAll({ where: { libraryId, url } })
    for (const src of existing) {
      if (src.status === 'captured' && (await this.libraryItemExists(src.libraryItemId))) {
        if (options.source && options.source.id !== src.id) {
          await options.source.update({ status: 'seen', libraryItemId: src.libraryItemId, url })
        }
        return { libraryItem: null, libraryItemId: src.libraryItemId, existing: true }
      }
    }

    const source = options.source || existing.find((s) => !s.feedId) || (await sourceModel.create({ libraryId, url, status: 'failed' }))

    return this.enqueue(async () => {
      try {
        const result = await captureArticle(url, { feedEntry: options.entry || null, feedTitle: options.feed?.title || null, uid: `urn:uuid:${source.id}` })
        const dir = await this.chooseDirectory(library.libraryFolders[0], { site: result.site, author: result.author, title: result.title, published: result.published })
        const libraryItem = await this.writeAndScan(library, dir, result.files)
        await source.update({ status: 'captured', url, title: result.title, libraryItemId: libraryItem.id, error: null })
        Logger.info(`[ArticleManager] Captured "${result.title}" (${result.type}) from ${url}`)
        return { libraryItem, libraryItemId: libraryItem.id, existing: false }
      } catch (error) {
        await source.update({ status: 'failed', url, error: error.message }).catch(() => {})
        Logger.warn(`[ArticleManager] Capture failed for ${url}: ${error.message}`)
        throw error instanceof ArticleError ? error : new ArticleError(error.message, 422)
      }
    })
  }

  /**
   * Save an uploaded PDF essay into an Articles library
   *
   * @param {string} libraryId
   * @param {{name:string, mv:Function, data?:Buffer}} file express-fileupload file
   * @param {{title?:string, author?:string, site?:string}} meta
   */
  async capturePdf(libraryId, file, meta = {}) {
    const library = await this.getArticlesLibrary(libraryId)
    if (!file?.name || Path.extname(file.name).toLowerCase() !== '.pdf') throw new ArticleError('Only PDF files can be uploaded here')
    const title = (meta.title || '').trim() || Path.basename(file.name, Path.extname(file.name)).replace(/[-_]+/g, ' ').trim()
    const site = (meta.site || '').trim() || 'Essays'
    const author = (meta.author || '').trim() || null
    return this.enqueue(async () => {
      const dir = await this.chooseDirectory(library.libraryFolders[0], { site, author, title })
      const libraryItem = await this.writeAndScan(library, dir, [
        { name: (folderName(Path.basename(file.name, Path.extname(file.name))) || 'document') + '.pdf', mv: file.mv.bind(file) },
        { name: 'metadata.opf', data: buildSidecarOpf({ title, author: author || site, publisher: site, tags: ['Essay'] }) }
      ])
      Logger.info(`[ArticleManager] Saved PDF "${title}" to "${dir}"`)
      return libraryItem
    })
  }

  /**
   * @param {string} feedUrl
   * @returns {Promise<NonNullable<Awaited<ReturnType<typeof parseFeed>>>>}
   */
  async fetchFeed(feedUrl) {
    let res
    try {
      res = await fetchUrl(feedUrl, { accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5', maxBytes: 15 * 1024 * 1024 })
    } catch (error) {
      throw new ArticleError(describeFetchError(error), 422)
    }
    const feed = await parseFeed(decodeText(res.buffer, res.contentType), res.finalUrl)
    if (!feed) throw new ArticleError('That URL is not an RSS or Atom feed', 422)
    return feed
  }

  /**
   * Subscribe a library to a feed. Entries already in the feed are marked seen, not captured.
   */
  async addFeed(libraryId, rawUrl) {
    await this.getArticlesLibrary(libraryId)
    let url
    try {
      url = normalizeUrl(rawUrl)
    } catch (error) {
      throw new ArticleError(error.message)
    }
    if (await Database.articleFeedModel.count({ where: { libraryId, url } })) throw new ArticleError('Already subscribed to that feed')

    const parsed = await this.fetchFeed(url)
    const feed = await Database.articleFeedModel.create({ libraryId, url, title: parsed.title || new URL(url).hostname, siteUrl: parsed.siteUrl, lastCheck: new Date() })
    const seen = new Set()
    const rows = []
    for (const entry of parsed.entries) {
      if (seen.has(entry.guid)) continue
      seen.add(entry.guid)
      rows.push({ libraryId, feedId: feed.id, guid: entry.guid, url: safeNormalize(entry.link), title: entry.title, status: 'seen' })
    }
    if (rows.length) await Database.articleSourceModel.bulkCreate(rows)
    Logger.info(`[ArticleManager] Subscribed library ${libraryId} to "${feed.title}" (${rows.length} existing entries marked seen)`)
    return feed
  }

  /**
   * Check one feed and capture entries not seen before (oldest first)
   *
   * @param {import('../models/ArticleFeed')} feed
   * @returns {Promise<{captured:number, failed:number, skipped:number}>}
   */
  async checkFeed(feed) {
    if (this.feedsInProgress.has(feed.id)) throw new ArticleError('This feed is already being checked', 409)
    this.feedsInProgress.add(feed.id)
    const stats = { captured: 0, failed: 0, skipped: 0 }
    try {
      let parsed
      try {
        parsed = await this.fetchFeed(feed.url)
      } catch (error) {
        const failCount = feed.failCount + 1
        await feed.update({ lastCheck: new Date(), lastError: error.message, failCount, enabled: failCount >= MAX_FEED_FAILURES ? false : feed.enabled })
        if (failCount >= MAX_FEED_FAILURES) Logger.warn(`[ArticleManager] Feed "${feed.title}" disabled after ${failCount} failed checks`)
        throw error
      }

      const known = new Set((await Database.articleSourceModel.findAll({ where: { feedId: feed.id }, attributes: ['guid'] })).map((s) => s.guid))
      const fresh = []
      const seenNow = new Set()
      for (const entry of parsed.entries) {
        if (known.has(entry.guid) || seenNow.has(entry.guid)) continue
        seenNow.add(entry.guid)
        fresh.push(entry)
      }
      // Oldest first so library "added" order follows publish order
      fresh.sort((a, b) => (Date.parse(a.published) || 0) - (Date.parse(b.published) || 0))
      // A feed that suddenly reshuffles its guids shouldn't dump its whole archive into the library
      const overflow = fresh.length > MAX_NEW_PER_CHECK ? fresh.splice(0, fresh.length - MAX_NEW_PER_CHECK) : []
      for (const entry of overflow) {
        await Database.articleSourceModel.create({ libraryId: feed.libraryId, feedId: feed.id, guid: entry.guid, url: safeNormalize(entry.link), title: entry.title, status: 'seen' })
        stats.skipped++
      }

      for (const entry of fresh) {
        const source = await Database.articleSourceModel.create({ libraryId: feed.libraryId, feedId: feed.id, guid: entry.guid, url: safeNormalize(entry.link), title: entry.title, status: 'failed' })
        try {
          if (!entry.link) throw new ArticleError('Feed entry has no link')
          const result = await this.captureUrl(feed.libraryId, entry.link, { feed, entry, source })
          if (result.existing) stats.skipped++
          else stats.captured++
        } catch (error) {
          await source.update({ status: 'failed', error: error.message }).catch(() => {})
          stats.failed++
        }
      }

      await feed.update({ title: feed.title || parsed.title, siteUrl: parsed.siteUrl || feed.siteUrl, lastCheck: new Date(), lastError: stats.failed ? `${stats.failed} article(s) failed to capture` : null, failCount: 0 })
      if (stats.captured || stats.failed) Logger.info(`[ArticleManager] Feed "${feed.title}": ${stats.captured} captured, ${stats.failed} failed, ${stats.skipped} skipped`)
      return stats
    } finally {
      this.feedsInProgress.delete(feed.id)
    }
  }

  async checkAllFeeds() {
    if (this.checkingFeeds) return
    this.checkingFeeds = true
    try {
      const feeds = await Database.articleFeedModel.findAll({ where: { enabled: true } })
      for (const feed of feeds) {
        // Skip feeds whose library was switched off as an Articles library
        const library = await Database.libraryModel.findByPk(feed.libraryId)
        if (!library?.settings?.articlesLibrary) continue
        await this.checkFeed(feed).catch((error) => Logger.warn(`[ArticleManager] Feed "${feed.title}" check failed: ${error.message}`))
      }
    } finally {
      this.checkingFeeds = false
    }
  }

  async getFeeds(libraryId) {
    const feeds = await Database.articleFeedModel.findAll({ where: { libraryId }, order: [['createdAt', 'ASC']] })
    const counts = await Database.articleSourceModel.count({ where: { libraryId, status: 'captured' }, group: ['feedId'] })
    const countMap = new Map(counts.map((c) => [c.feedId, c.count]))
    return feeds.map((f) => ({ ...f.toJSON(), articleCount: countMap.get(f.id) || 0, checking: this.feedsInProgress.has(f.id) }))
  }
}

module.exports = new ArticleManager()
module.exports.ArticleError = ArticleError
