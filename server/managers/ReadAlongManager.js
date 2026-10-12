const crypto = require('crypto')
const Path = require('path')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')

/**
 * Read-along: keeps a user's place in an audiobook and in the EPUB of the same
 * book in step.
 *
 * An admin links an audiobook item to an ebook item. The bookfire-aligner
 * sidecar (aligner/ in this repo) aligns the two and writes a map of
 * (audio time <-> CFI) anchors to <metadata>/readalong/<contentKey>/map.json.
 * From then on every progress update on one side is mirrored to the other.
 */

const ALIGNER_URL = (process.env.READALONG_ALIGNER_URL || 'http://bookfire-aligner:8790').replace(/\/$/, '')
const ALIGNER_TOKEN = process.env.READALONG_ALIGNER_TOKEN || ''
const POLL_INTERVAL_MS = 10000
// Bump to re-align every link (e.g. when the map format changes)
const CONTENT_KEY_VERSION = 1
const MAP_CACHE_SIZE = 8
// Audio that is this far past the last aligned sentence is intro/credits/music, not text
const MAX_GAP_SECONDS = 20
// The reader reports where the visible page (or two-page spread) starts. Measured on a real
// book in the web reader, the sentence on screen was up to ~90 sentences after that point
// (short dialogue lines on a spread) and, because epub.js sometimes lands one page late,
// up to ~40 before it. Within this window the two positions count as the same place.
const PAGE_SENTENCES_AHEAD = 100
const PAGE_SENTENCES_BEHIND = 40
// Links waiting for or being aligned at once; the aligner works through them one by one
const QUEUE_LIMIT = 5

/**
 * @typedef Anchor
 * @property {number|null} t audio start in seconds across all tracks; null if the sentence was not narrated
 * @property {number|null} e audio end in seconds
 * @property {string} c CFI of the sentence start
 * @property {[number, number]} k reading order: [text node number from `nodes`, character offset]
 *
 * @typedef ReadAlongMap
 * @property {number} version
 * @property {string} alignerVersion
 * @property {number} duration total audio seconds
 * @property {number} coverage
 * @property {Anchor[]} anchors in reading order
 * @property {Record<string, number>} nodes epub.js path of every text node in the book -> its number in reading order
 *
 * @typedef LoadedMap
 * @property {ReadAlongMap} map
 * @property {Anchor[]} byPosition every anchor, reading order
 * @property {Anchor[]} byTime narrated anchors, audio order
 * @property {string[]} sortedPaths node paths sorted as strings, to find the first text node inside an element
 */

/**
 * Splits an epub.js CFI into the path of the node it points at and the offset in it.
 * Kept in step with aligner/src/cfi.js.
 *
 * epub.js numbers text nodes among text nodes only, so CFI strings can't be put in
 * reading order by themselves; the map's `nodes` table does that.
 *
 * @param {string} cfi
 * @returns {{ path: string, offset: number }|null}
 */
function parseCfi(cfi) {
  const match = /^epubcfi\((.*)\)$/.exec(String(cfi || '').trim())
  if (!match) return null
  const parts = match[1].replace(/\[[^\]]*\]/g, '').split(',')
  const full = parts.length >= 3 ? parts[0] + parts[1] : parts[0]
  const offsetMatch = /:(\d+)$/.exec(full)
  const path = offsetMatch ? full.slice(0, offsetMatch.index) : full
  if (!/^(\/\d+)+(!(\/\d+)*)?$/.test(path)) return null
  return { path, offset: offsetMatch ? Number(offsetMatch[1]) : 0 }
}

/**
 * @param {number} pageIndex anchor index of the reader's reported page start
 * @param {number} sentenceIndex anchor index of a sentence
 * @returns {boolean} whether that sentence is (about) on the page
 */
function isOnPage(pageIndex, sentenceIndex) {
  const distance = sentenceIndex - pageIndex
  return distance >= -PAGE_SENTENCES_BEHIND && distance <= PAGE_SENTENCES_AHEAD
}

/**
 * Index of the last element for which `isAtOrBefore` is true, or -1.
 * @template T
 * @param {T[]} list sorted
 * @param {(item: T) => boolean} isAtOrBefore
 */
function lastIndexAtOrBefore(list, isAtOrBefore) {
  let lo = 0
  let hi = list.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (isAtOrBefore(list[mid])) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}

/**
 * Best guess at a BCP 47 tag from a book's language metadata
 * @param {string} language
 */
function toLanguageTag(language) {
  const value = String(language || '').trim()
  if (/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(value)) return value
  const byName = { english: 'en-US', spanish: 'es', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', dutch: 'nl' }
  return byName[value.toLowerCase()] || 'en-US'
}

class ReadAlongManager {
  constructor() {
    /** @type {Map<string, import('../models/ReadAlongLink')>} links by audio and by ebook library item id */
    this.linksByItemId = new Map()
    /** @type {Map<string, string>} library item id -> media (book) id, for the linked items */
    this.mediaIdByItemId = new Map()
    /** @type {Map<string, string>} link id -> status the book cards were last sent */
    this.cardStatusByLinkId = new Map()
    /** @type {Map<string, LoadedMap>} by content key, most recently used last */
    this.mapCache = new Map()
    this.pollTimer = null
  }

  get readAlongPath() {
    return Path.posix.join(global.MetadataPath, 'readalong')
  }

  /**
   * Load links into memory and resume watching jobs that were running at shutdown
   */
  async init() {
    const links = await Database.readAlongLinkModel.findAll()
    for (const link of links) await this.cacheLink(link)
    if (links.some((l) => ['queued', 'aligning'].includes(l.status))) this.startPolling()
    Logger.info(`[ReadAlongManager] Loaded ${links.length} read-along link(s)`)
  }

  /** @param {import('../models/ReadAlongLink')} link */
  async cacheLink(link) {
    this.linksByItemId.set(link.audioLibraryItemId, link)
    this.linksByItemId.set(link.ebookLibraryItemId, link)
    this.cardStatusByLinkId.set(link.id, link.status)
    const items = await Database.libraryItemModel.findAll({
      where: { id: [link.audioLibraryItemId, link.ebookLibraryItemId] },
      attributes: ['id', 'mediaId']
    })
    items.forEach((li) => this.mediaIdByItemId.set(li.id, li.mediaId))
  }

  /** @param {import('../models/ReadAlongLink')} link */
  uncacheLink(link) {
    this.cardStatusByLinkId.delete(link.id)
    for (const id of [link.audioLibraryItemId, link.ebookLibraryItemId]) {
      this.linksByItemId.delete(id)
      this.mediaIdByItemId.delete(id)
    }
  }

  get queueLimit() {
    return QUEUE_LIMIT
  }

  /**
   * @returns {import('../models/ReadAlongLink')[]} links waiting for or being aligned, oldest first
   */
  getQueue() {
    return [...new Set(this.linksByItemId.values())].filter((l) => ['queued', 'aligning'].includes(l.status)).sort((a, b) => a.createdAt - b.createdAt)
  }

  isQueueFull() {
    return this.getQueue().length >= QUEUE_LIMIT
  }

  /**
   * @param {string} contentKey
   */
  getMapPath(contentKey) {
    return Path.posix.join(this.readAlongPath, contentKey, 'map.json')
  }

  /**
   * @param {string} libraryItemId
   * @returns {import('../models/ReadAlongLink')|null}
   */
  getLinkForItem(libraryItemId) {
    return this.linksByItemId.get(libraryItemId) || null
  }

  /**
   * What a book card shows for a linked item
   *
   * @param {string} libraryItemId
   * @returns {{ partner: 'audiobook'|'ebook'|'self', status: string }|null} partner is the other format, self when one item has both
   */
  getCardInfo(libraryItemId) {
    const link = this.linksByItemId.get(libraryItemId)
    if (!link) return null
    let partner = 'self'
    if (link.audioLibraryItemId !== link.ebookLibraryItemId) partner = link.audioLibraryItemId === libraryItemId ? 'ebook' : 'audiobook'
    return { partner, status: link.status }
  }

  /**
   * Re-sends both items so book cards pick up a new, removed or changed link
   *
   * @param {import('../models/ReadAlongLink')} link
   */
  emitItemUpdates(link) {
    const ids = [...new Set([link.audioLibraryItemId, link.ebookLibraryItemId])]
    Promise.all(ids.map((id) => Database.libraryItemModel.getExpandedById(id)))
      .then((items) => items.filter(Boolean).forEach((item) => SocketAuthority.libraryItemEmitter('item_updated', item)))
      .catch((error) => Logger.error(`[ReadAlongManager] Failed to send item updates for link ${link.id}`, error))
  }

  /**
   * Hash of the files an alignment depends on. File identity and size/mtime are
   * enough to notice a replaced file without reading hundreds of MB.
   *
   * @param {import('../models/LibraryItem')} audioItem expanded
   * @param {import('../models/LibraryItem')} ebookItem expanded
   */
  getContentKey(audioItem, ebookItem) {
    const fileId = (f) => [f.ino, f.metadata?.size, f.metadata?.mtimeMs]
    const payload = JSON.stringify({
      v: CONTENT_KEY_VERSION,
      audio: audioItem.media.includedAudioFiles.map(fileId),
      ebook: fileId(ebookItem.media.ebookFile)
    })
    return crypto.createHash('sha256').update(payload).digest('hex')
  }

  /**
   * Checks the pair can be aligned
   *
   * @param {import('../models/LibraryItem')} audioItem expanded
   * @param {import('../models/LibraryItem')} ebookItem expanded
   * @returns {string|null} why not, or null when it can
   */
  validatePair(audioItem, ebookItem) {
    if (audioItem.mediaType !== 'book' || ebookItem.mediaType !== 'book') return 'Only books can be linked'
    if (!audioItem.media.hasAudioTracks) return 'The audiobook has no audio files'
    if (!ebookItem.media.ebookFile) return 'The ebook item has no ebook file'
    if (ebookItem.media.ebookFile.ebookFormat !== 'epub') return 'Only EPUB ebooks can be linked'
    return null
  }

  /**
   * @param {string} audioLibraryItemId
   * @param {string} ebookLibraryItemId
   * @param {import('../models/User')} user
   * @returns {Promise<{ link?: import('../models/ReadAlongLink'), error?: string, statusCode?: number }>}
   */
  async link(audioLibraryItemId, ebookLibraryItemId, user) {
    const [audioItem, ebookItem] = await Promise.all([Database.libraryItemModel.getExpandedById(audioLibraryItemId), Database.libraryItemModel.getExpandedById(ebookLibraryItemId)])
    if (!audioItem || !ebookItem) return { error: 'Library item not found', statusCode: 404 }
    const invalid = this.validatePair(audioItem, ebookItem)
    if (invalid) return { error: invalid, statusCode: 400 }

    for (const id of new Set([audioItem.id, ebookItem.id])) {
      const existing = this.getLinkForItem(id)
      if (existing) return { error: 'One of these books is already linked. Unlink it first.', statusCode: 409 }
    }

    const contentKey = this.getContentKey(audioItem, ebookItem)
    // Files that were aligned before reuse their map and skip the queue
    if (this.isQueueFull() && !(await fs.pathExists(this.getMapPath(contentKey)))) {
      return { error: `The read-along queue is full (${QUEUE_LIMIT} books). Try again when one finishes.`, statusCode: 429 }
    }

    const link = await Database.readAlongLinkModel.create({
      audioLibraryItemId: audioItem.id,
      ebookLibraryItemId: ebookItem.id,
      contentKey,
      status: 'queued',
      createdByUserId: user.id
    })
    await this.cacheLink(link)
    this.emitItemUpdates(link)
    Logger.info(`[ReadAlongManager] "${user.username}" linked "${audioItem.media.title}" (audio) with "${ebookItem.media.title}" (ebook)`)
    await this.submit(link, audioItem, ebookItem)
    return { link }
  }

  /** @param {import('../models/ReadAlongLink')} link */
  async unlink(link) {
    this.uncacheLink(link)
    await link.destroy()
    // The map stays on disk under its content key, so linking the same files again is instant
    this.emitUpdate(link, true)
  }

  /**
   * Sends the pair to the aligner. A map that already exists for the same files is reused.
   *
   * @param {import('../models/ReadAlongLink')} link
   * @param {import('../models/LibraryItem')} [audioItem] expanded
   * @param {import('../models/LibraryItem')} [ebookItem] expanded
   * @param {boolean} [force] re-align even if a map exists
   */
  async submit(link, audioItem = null, ebookItem = null, force = false) {
    audioItem = audioItem || (await Database.libraryItemModel.getExpandedById(link.audioLibraryItemId))
    ebookItem = ebookItem || (await Database.libraryItemModel.getExpandedById(link.ebookLibraryItemId))
    const contentKey = this.getContentKey(audioItem, ebookItem)
    try {
      const status = await this.alignerRequest(`/jobs${force ? '?force=1' : ''}`, {
        method: 'POST',
        body: JSON.stringify({
          key: contentKey,
          audioFiles: audioItem.media.includedAudioFiles.map((af) => af.metadata.path),
          epubPath: ebookItem.media.ebookFile.metadata.path,
          // Only for display in the aligner's job list
          title: [audioItem.media.title, audioItem.media.authorName].filter(Boolean).join(' · ').slice(0, 300),
          language: toLanguageTag(ebookItem.media.language || audioItem.media.language)
        })
      })
      await link.update({ contentKey, error: null })
      await this.applyJobStatus(link, status)
    } catch (error) {
      Logger.error(`[ReadAlongManager] Failed to submit link ${link.id} to the aligner`, error.message)
      await link.update({ status: 'failed', error: `Aligner unavailable: ${error.message}` })
      this.emitUpdate(link)
    }
  }

  /**
   * Whether the aligner is paused, or null when it cannot be reached
   *
   * @returns {Promise<boolean|null>}
   */
  async getAlignerPaused() {
    try {
      const health = await this.alignerRequest('/health', {}, 3000)
      return !!health?.paused
    } catch {
      return null
    }
  }

  /**
   * Pausing freezes the job being aligned (freeing the CPU) and holds the queue
   *
   * @param {boolean} paused
   * @returns {Promise<boolean>} the aligner's state afterwards
   */
  async setAlignerPaused(paused) {
    const body = await this.alignerRequest(paused ? '/pause' : '/resume', { method: 'POST' })
    if (!body) throw new Error('This aligner version cannot pause')
    Logger.info(`[ReadAlongManager] Aligner ${body.paused ? 'paused' : 'resumed'}`)
    SocketAuthority.adminEmitter('readalong_paused', { paused: body.paused })
    return body.paused
  }

  /**
   * @param {string} path
   * @param {RequestInit} [init]
   * @param {number} [timeoutMs]
   */
  async alignerRequest(path, init = {}, timeoutMs = 15000) {
    const headers = { 'Content-Type': 'application/json' }
    if (ALIGNER_TOKEN) headers.Authorization = `Bearer ${ALIGNER_TOKEN}`
    const res = await fetch(`${ALIGNER_URL}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) })
    const body = await res.json().catch(() => ({}))
    if (res.status === 404) return null
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
    return body
  }

  /**
   * @param {import('../models/ReadAlongLink')} link
   * @param {{ state: string, progress: number, error: string|null, coverage?: number, alignerVersion?: string }|null} status
   */
  async applyJobStatus(link, status) {
    if (!status) {
      // The aligner restarted and forgot a queued job; send it again
      Logger.warn(`[ReadAlongManager] Aligner lost the job for link ${link.id}, resubmitting`)
      return this.submit(link)
    }
    const update = { status: status.state, progress: status.progress ?? 0, error: status.error || null }
    if (status.state === 'ready') {
      update.coverage = status.coverage ?? null
      update.alignerVersion = status.alignerVersion ?? null
      this.mapCache.delete(link.contentKey)
    }
    const changed = Object.keys(update).some((key) => link[key] !== update[key])
    if (changed) {
      await link.update(update)
      this.emitUpdate(link)
    }
    if (['queued', 'aligning'].includes(link.status)) this.startPolling()
  }

  startPolling() {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => this.poll().catch((error) => Logger.error('[ReadAlongManager] Poll failed', error)), POLL_INTERVAL_MS)
  }

  async poll() {
    const pending = this.getQueue()
    if (!pending.length) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
      return
    }
    for (const link of pending) {
      try {
        await this.applyJobStatus(link, await this.alignerRequest(`/jobs/${link.contentKey}`))
      } catch (error) {
        Logger.warn(`[ReadAlongManager] Could not reach the aligner for link ${link.id}: ${error.message}`)
      }
    }
  }

  /**
   * Marks a ready link stale when its files changed since it was aligned
   *
   * @param {import('../models/ReadAlongLink')} link
   */
  async checkStale(link) {
    if (link.status !== 'ready') return
    const [audioItem, ebookItem] = await Promise.all([Database.libraryItemModel.getExpandedById(link.audioLibraryItemId), Database.libraryItemModel.getExpandedById(link.ebookLibraryItemId)])
    if (!audioItem || !ebookItem || this.validatePair(audioItem, ebookItem)) return
    if (this.getContentKey(audioItem, ebookItem) !== link.contentKey) {
      await link.update({ status: 'stale' })
      this.emitUpdate(link)
    }
  }

  /**
   * @param {import('../models/ReadAlongLink')} link
   * @param {boolean} [removed]
   */
  emitUpdate(link, removed = false) {
    SocketAuthority.emitter('readalong_updated', { ...link.toJSON(), removed })
    if (removed) return this.emitItemUpdates(link)
    // Progress ticks while aligning do not change the cards
    if (this.cardStatusByLinkId.get(link.id) !== link.status) {
      this.cardStatusByLinkId.set(link.id, link.status)
      this.emitItemUpdates(link)
    }
  }

  /**
   * @param {string} contentKey
   * @returns {Promise<LoadedMap|null>}
   */
  async loadMap(contentKey) {
    const cached = this.mapCache.get(contentKey)
    if (cached) {
      this.mapCache.delete(contentKey)
      this.mapCache.set(contentKey, cached)
      return cached
    }
    const mapPath = this.getMapPath(contentKey)
    if (!(await fs.pathExists(mapPath))) return null
    /** @type {ReadAlongMap} */
    // libs/fsExtra has no readJson
    const map = JSON.parse(await fs.readFile(mapPath, 'utf8'))
    const loaded = {
      map,
      byPosition: map.anchors,
      byTime: map.anchors.filter((a) => a.t != null).sort((a, b) => a.t - b.t),
      sortedPaths: Object.keys(map.nodes).sort()
    }
    this.mapCache.set(contentKey, loaded)
    if (this.mapCache.size > MAP_CACHE_SIZE) this.mapCache.delete(this.mapCache.keys().next().value)
    return loaded
  }

  /**
   * @param {LoadedMap} loaded
   * @param {number} seconds
   * @returns {Anchor|null} the sentence being narrated, or null outside the text (intro, credits)
   */
  anchorForTime(loaded, seconds) {
    const i = lastIndexAtOrBefore(loaded.byTime, (a) => a.t <= seconds)
    if (i === -1) return null
    const anchor = loaded.byTime[i]
    if (seconds - (anchor.e ?? anchor.t) > MAX_GAP_SECONDS) return null
    return anchor
  }

  /**
   * @param {LoadedMap} loaded
   * @param {string} cfi
   * @returns {[number, number]|null} comparable with Anchor.k
   */
  readingOrderKey(loaded, cfi) {
    const parsed = parseCfi(cfi)
    if (!parsed) return null
    const node = loaded.map.nodes[parsed.path]
    if (node !== undefined) return [node, parsed.offset]

    // Points at an element (e.g. the top of a page): use the first text node inside it
    const prefix = parsed.path.includes('!') ? `${parsed.path}/` : `${parsed.path}!/`
    let i = lastIndexAtOrBefore(loaded.sortedPaths, (p) => p < prefix) + 1
    let first = null
    for (; i < loaded.sortedPaths.length && loaded.sortedPaths[i].startsWith(prefix); i++) {
      const n = loaded.map.nodes[loaded.sortedPaths[i]]
      if (first === null || n < first) first = n
    }
    return first === null ? null : [first, 0]
  }

  /**
   * @param {LoadedMap} loaded
   * @param {string} cfi
   * @returns {{ anchor: Anchor, index: number }|null} the sentence at the reading position, or null if it was not narrated
   */
  anchorForCfi(loaded, cfi) {
    const key = this.readingOrderKey(loaded, cfi)
    if (!key) return null
    const index = lastIndexAtOrBefore(loaded.byPosition, (a) => a.k[0] < key[0] || (a.k[0] === key[0] && a.k[1] <= key[1]))
    if (index === -1) return null
    const anchor = loaded.byPosition[index]
    return anchor.t == null ? null : { anchor, index }
  }

  /**
   * Called after every progress update; mirrors it to the linked item.
   * Never throws into the caller.
   *
   * @param {import('../models/User')} user
   * @param {string} libraryItemId
   * @param {import('../models/User').ProgressUpdatePayload} payload
   */
  async onProgressUpdated(user, libraryItemId, payload) {
    try {
      const link = this.getLinkForItem(libraryItemId)
      if (!link || link.status !== 'ready' || payload.episodeId) return

      const hasTime = !isNaN(parseFloat(payload.currentTime))
      const hasLocation = typeof payload.ebookLocation === 'string' && payload.ebookLocation.startsWith('epubcfi')
      let direction = null
      if (libraryItemId === link.audioLibraryItemId && hasTime && !hasLocation) direction = 'audioToEbook'
      else if (libraryItemId === link.ebookLibraryItemId && hasLocation && !hasTime) direction = 'ebookToAudio'
      if (!direction) return

      const loaded = await this.loadMap(link.contentKey)
      if (!loaded) return

      const targetItemId = direction === 'audioToEbook' ? link.ebookLibraryItemId : link.audioLibraryItemId
      const targetProgress = user.getMediaProgress(this.mediaIdByItemId.get(targetItemId))
      if (targetProgress?.isFinished) return
      // Newest wins: a late upload of an old offline session must not drag the other side back.
      // (When audio and EPUB share one item the target is the row that was just written.)
      const sourceTime = payload.lastUpdate ? new Date(payload.lastUpdate).valueOf() : Date.now()
      if (targetItemId !== libraryItemId && targetProgress && targetProgress.updatedAt?.valueOf() > sourceTime) return

      /** @type {import('../models/User').ProgressUpdatePayload} */
      let update
      let previous
      if (direction === 'audioToEbook') {
        const anchor = this.anchorForTime(loaded, Number(payload.currentTime))
        if (!anchor) return
        const index = loaded.byPosition.indexOf(anchor)
        // The reader's page already shows (or is just before) the narrated sentence
        const current = targetProgress?.ebookLocation ? this.anchorForCfi(loaded, targetProgress.ebookLocation) : null
        if (current && isOnPage(current.index, index)) return
        update = { libraryItemId: targetItemId, ebookLocation: anchor.c, ebookProgress: index / Math.max(1, loaded.byPosition.length - 1) }
        previous = targetProgress?.ebookLocation ? { ebookLocation: targetProgress.ebookLocation } : null
      } else {
        const found = this.anchorForCfi(loaded, payload.ebookLocation)
        if (!found) return
        const seconds = found.anchor.t
        // Opening or re-rendering the page the narrator is on must not pull the audio back to the top of the page
        const listening = targetProgress ? this.anchorForTime(loaded, targetProgress.currentTime) : null
        const listeningIndex = listening ? loaded.byPosition.indexOf(listening) : -1
        if (listeningIndex !== -1 && isOnPage(found.index, listeningIndex)) return
        const duration = targetProgress?.duration || loaded.map.duration
        update = { libraryItemId: targetItemId, currentTime: seconds, duration, progress: duration ? seconds / duration : 0 }
        previous = targetProgress ? { currentTime: targetProgress.currentTime } : null
      }

      const result = await user.createUpdateMediaProgressFromPayload(update, { readAlongSync: true })
      const mediaProgress = result.mediaProgress
      if (!mediaProgress) return
      if (previous) {
        mediaProgress.extraData = { ...(mediaProgress.extraData || {}), readAlongPrev: { ...previous, at: Date.now() } }
        mediaProgress.changed('extraData', true)
        await mediaProgress.save()
      }
      SocketAuthority.clientEmitter(user.id, 'user_item_progress_updated', {
        id: mediaProgress.id,
        readAlongSync: true,
        data: mediaProgress.getOldMediaProgress()
      })
    } catch (error) {
      Logger.error(`[ReadAlongManager] Sync failed for item ${libraryItemId}`, error)
    }
  }

  /**
   * Puts the linked item back where it was before the last read-along jump
   *
   * @param {import('../models/User')} user
   * @param {string} libraryItemId the item whose position was moved
   */
  async undoLastSync(user, libraryItemId) {
    const mediaProgress = user.getMediaProgress(this.mediaIdByItemId.get(libraryItemId))
    const previous = mediaProgress?.extraData?.readAlongPrev
    if (!previous) return null
    const update = { libraryItemId }
    if (previous.ebookLocation) update.ebookLocation = previous.ebookLocation
    if (previous.currentTime !== undefined) update.currentTime = previous.currentTime
    const result = await user.createUpdateMediaProgressFromPayload(update, { readAlongSync: true })
    if (result.mediaProgress) {
      const extraData = { ...(result.mediaProgress.extraData || {}) }
      delete extraData.readAlongPrev
      result.mediaProgress.extraData = extraData
      result.mediaProgress.changed('extraData', true)
      await result.mediaProgress.save()
      SocketAuthority.clientEmitter(user.id, 'user_item_progress_updated', {
        id: result.mediaProgress.id,
        readAlongSync: true,
        data: result.mediaProgress.getOldMediaProgress()
      })
    }
    return result.mediaProgress
  }
}

module.exports = new ReadAlongManager()
