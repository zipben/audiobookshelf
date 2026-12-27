const Path = require('path')
const axios = require('axios')
const { Op, DataTypes } = require('sequelize')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')
const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const Watcher = require('../Watcher')
const BookFinder = require('../finders/BookFinder')
const Scanner = require('../scanner/Scanner')
const LibraryItemScanner = require('../scanner/LibraryItemScanner')
const JackettController = require('../controllers/JackettController')
const { sanitizeFilename } = require('../utils/fileUtils')
const prober = require('../utils/prober')

/**
 * "Sonarr for audiobooks", driven by the wish list.
 *
 *   wanted ──(admin picks a release)──> grabbed ─> downloading ─> syncing ─> importing ─> done
 *
 * - wanted:      edition chosen (Audible ASIN), nothing grabbed yet
 * - grabbed/downloading: torrent added to Deluge on the seedbox, polled for progress
 * - syncing:     finished on the seedbox; waiting for seedbox-sync (FTP) to drop it in staging
 * - importing:   files are moved into the library, scanned, then matched by the stored ASIN
 * - done / failed
 *
 * Config lives in /config/audiobook-fetch.json (secrets: Jackett API key, Deluge password),
 * so there is no settings UI.
 */

const CONFIG_PATH = Path.join(global.ConfigPath || '/config', 'audiobook-fetch.json')
const STATE_PATH = Path.join(global.ConfigPath || '/config', 'audiobook-fetch-state.json')
const FEED_POLL_MS = 30 * 60 * 1000
const FEED_KEEP_DAYS = 30
const POLL_MS = 60 * 1000
const SEARCH_CACHE_MS = 30 * 60 * 1000
const ACTIVE = ['grabbed', 'downloading', 'syncing', 'importing']

const AUDIO_EXT = new Set(['.mp3', '.m4b', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wma', '.wav', '.mp4', '.aiff'])
const KEEP_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.cue', '.pdf'])
const ARCHIVE_EXT = new Set(['.rar', '.zip', '.7z', '.tar', '.gz'])
/** Ebook formats, best first */
const EBOOK_EXT = ['.epub', '.kepub', '.azw3', '.mobi', '.pdf']

const DRAMA_RX = /graphic ?audio|(full|ensemble)[ -]?cast|drama(ti[sz]ed|ti[sz]ation)?s?\b|radio (play|drama|4|four)|audio ?drama|adaptation|\bbbc\b/i
const DRAMA_STRONG_RX = /graphic ?audio|(full|ensemble)[ -]?cast|drama(ti[sz]ed|ti[sz]ation)?s?\b|radio (play|drama)|audio ?drama|adaptation/i
const EBOOK_RX = /\b(epub|epup|mobi|azw3?|kindle|pdf|cbz|cbr|ebooks?)\b/i
const VIDEO_RX = /\b(2160p|1080p|720p|480p|blu-?ray|brrip|bdrip|web-?dl|webrip|hdtv|dvdrip|x264|x265|h ?26[45]|hevc|xvid|yify|remux|s\d{1,2}e\d{1,2})\b/i
const STRONG_AUDIO_RX = /\b(audio ?books?|unabridged|narrated|read by|m4b|mp3)\b/i
const AUDIO_HINT_RX = /\b(mp3|m4b|m4a|flac|ogg|opus|audio ?books?|unabridged|narrated|read by|kbps)\b/i
/** Known audio drama producers: [label, regex] */
const PRODUCERS = [
  ['BBC', /\bbbc\b/i],
  ['Graphic Audio', /graphic ?audio/i],
  ['NPR', /\bnpr\b|mind'?s eye/i],
  ['Audible Original', /audible original/i]
]
function producerOf(text) {
  const hit = PRODUCERS.find(([, rx]) => rx.test(text || ''))
  return hit ? hit[0] : null
}
const COLLECTION_RX = /\bbooks?\s*\d{1,2}\s*(-|to|&|thru)\s*\d{1,2}\b|\bcollection\b|box ?set|\bomnibus\b|\btrilogy\b|\bquadrilogy\b|\bcomplete (series|saga)\b|\bseries\b|\b\d+ books\b/i
const STOPWORDS = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'for', 'book', 'novel'])

function normalize(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokens(str) {
  return normalize(str)
    .split(' ')
    .filter((t) => t && !STOPWORDS.has(t))
}

/** Main title: drop subtitles and "(Dramatised)" style notes */
function mainTitle(title) {
  return (title || '').split(/:| - | \(|\[/)[0].trim() || title || ''
}

/** Last names of the credited authors (3+ letters), used to recognise the author in a release name */
function authorLastNames(author) {
  return (author || '')
    .split(/,|&| and /)
    .map((name) => tokens(name).pop())
    .filter((t) => t && t.length >= 3)
}

function formatRuntime(min) {
  if (!min) return ''
  const h = Math.floor(min / 60)
  const m = Math.round(min % 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

function formatSize(bytes) {
  if (!bytes) return '?'
  const gb = bytes / 1024 ** 3
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
}

/** Base32 (32 chars) or hex (40 chars) btih -> lowercase hex */
function btihToHex(btih) {
  if (!btih) return null
  if (/^[0-9a-f]{40}$/i.test(btih)) return btih.toLowerCase()
  if (/^[a-z2-7]{32}$/i.test(btih)) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
    let bits = ''
    for (const c of btih.toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0')
    let hex = ''
    for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
    return hex.slice(0, 40)
  }
  return null
}

function hashFromMagnet(magnet) {
  const m = /xt=urn:btih:([a-z0-9]+)/i.exec(magnet || '')
  return m ? btihToHex(m[1]) : null
}

// Words that are (practically) never English titles vs. ones that need a second hint
const FOREIGN_STRONG = new Set(['der', 'das', 'und', 'ein', 'eine', 'einer', 'vom', 'zum', 'zur', 'mit', 'nicht', 'ich', 'auf', 'ist', 'wie', 'les', 'et', 'une', 'dans', 'pour', 'avec', 'los', 'las', 'una', 'gli', 'della', 'che', 'het', 'een', 'och', 'att'])
const FOREIGN_WEAK = new Set(['die', 'la', 'le', 'el', 'il', 'de', 'des', 'du', 'del', 'con', 'un', 'van', 'en', 'y', 'et'])
const FOREIGN_TAG_RX = /\b(german|deutsch|h[oö]rbuch|french|fran[cç]ais|spanish|espa[nñ]ol|italian|italiano|dutch|nederlands|polish|polski|russian|portugu[eê]s|swedish|svenska)\b|[\[(](ger|deu|de|fr|fre|esp|spa|ita|nl|pl|ru|pt)[\])]/i
const PERSON_STOP = new Set(['the', 'of', 'a', 'an', 'and', 'series', 'book', 'books', 'saga', 'collection', 'trilogy', 'vol', 'volume', 'part', 'complete', 'unabridged'])

/**
 * Release name -> { bookTitle, author, format, bitrate }
 * nameFormat 'title-author': the indexer always posts "Title - Author [M4B] [128 Kbps]" (AudioBook Bay);
 * otherwise guess, trying "Author - Title" first (TorrentDay)
 */
function parseReleaseName(name, nameFormat) {
  const raw = name || ''
  const format = (/\b(m4b|mp3|m4a|flac|aac|opus|ogg)\b/i.exec(raw) || [])[1]?.toUpperCase() || null
  const bitrate = (/(\d{2,3})\s*kbps/i.exec(raw) || [])[1] ? `${/(\d{2,3})\s*kbps/i.exec(raw)[1]} Kbps` : null
  let clean = raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((unabridged|abridged|retail|audiobook|\d{4})\)/gi, ' ')
    .replace(/[-\s](m4b|mp3|m4a|flac)\s*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[-:\s]+$/, '')
  const looksLikePerson = (s) => {
    const words = s.trim().split(/\s+/)
    if (words.length < 2 || words.length > 6 || /\d/.test(s)) return false
    return words.every((w) => /^[A-Z][\p{L}'.-]*$/u.test(w) || /^[A-Z]\.?$/.test(w) || w === ',') && !words.some((w) => PERSON_STOP.has(w.toLowerCase()))
  }
  let bookTitle = clean
  let author = null
  const idx = clean.lastIndexOf(' - ')
  if (idx > 0 && nameFormat === 'title-author') {
    ;[bookTitle, author] = [clean.slice(0, idx).trim(), clean.slice(idx + 3).trim()]
  } else if (idx > 0) {
    const firstIdx = clean.indexOf(' - ')
    const firstLeft = clean.slice(0, firstIdx).trim()
    const right = clean.slice(idx + 3).trim()
    if (looksLikePerson(firstLeft.split(',')[0])) [bookTitle, author] = [clean.slice(firstIdx + 3).trim(), firstLeft]
    else if (looksLikePerson(right.split(',')[0])) [bookTitle, author] = [clean.slice(0, idx).trim(), right]
  } else if (clean.includes(': ')) {
    const [left, ...rest] = clean.split(': ')
    if (looksLikePerson(left)) [bookTitle, author] = [rest.join(': '), left]
  }
  return { bookTitle: bookTitle || clean, author, format, bitrate }
}

/**
 * TorrentDay ebook names: "Sarah Weinman - Without Consent 2025 RETAIL EPUB eBook-CTO"
 */
function parseEbookName(name) {
  const raw = name || ''
  const format = (/\b(epub|kepub|azw3|mobi)\b/i.exec(raw) || [])[1]?.toUpperCase() || null
  const clean = raw
    .replace(/[-.]\w+$/, (m) => (/^-[A-Za-z0-9]{2,12}$/.test(m) && /ebook|epub|retail|pdf|mobi|azw3/i.test(raw) ? '' : m)) // release group
    .replace(/\b(retail|e-?book|epub|kepub|azw3|mobi|pdf|converted|repack)\b/gi, ' ')
    .replace(/\b(19|20)\d{2}\b\s*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const withoutYear = clean.replace(/\s(19|20)\d{2}(\s|$).*$/, '').trim() || clean
  const idx = withoutYear.indexOf(' - ')
  if (idx > 0) return { bookTitle: withoutYear.slice(idx + 3).trim(), author: withoutYear.slice(0, idx).trim(), format, bitrate: null }
  return { bookTitle: withoutYear, author: null, format, bitrate: null }
}

/** A book (EPUB/AZW3/MOBI), not one of the comics or magazines that share TorrentDay's Books category */
function isEbookRelease(name) {
  return /\b(epub|kepub|azw3|mobi)\b/i.test(name || '') && !/\b(comics?|magazine|newspaper)\b/i.test(name || '')
}

/**
 * Names without " - " ("Katie Shepard God of Thieves"): possible author/title splits, most
 * likely first; "James Patterson and Adam Hamdy Private Monaco" keeps both authors together
 */
function authorSplits(text) {
  const words = (text || '').split(/\s+/).filter(Boolean)
  const out = []
  const andAt = words.findIndex((w, i) => i > 0 && i < 4 && /^(and|&)$/i.test(w))
  if (andAt > 0) for (const extra of [3, 4, 2]) out.push(andAt + extra)
  for (const k of [2, 3, 4]) out.push(k)
  return [...new Set(out)].filter((k) => k < words.length).map((k) => ({ author: words.slice(0, k).join(' '), title: words.slice(k).join(' ') }))
}

/** 'other' when the title looks non-English */
function detectLanguage(name, bookTitle) {
  if (FOREIGN_TAG_RX.test(name || '')) return 'other'
  if (/[\u0400-\u04ff\u0600-\u06ff\u3040-\u30ff\u4e00-\u9fff]/.test(name || '')) return 'other'
  const words = (bookTitle || '').toLowerCase().normalize('NFC').split(/[^\p{L}']+/u).filter(Boolean)
  const strong = words.filter((w) => FOREIGN_STRONG.has(w)).length
  const weak = words.filter((w) => FOREIGN_WEAK.has(w)).length
  const accents = /[äöüßñçàèéêòóìíõã]/i.test(bookTitle || '')
  if (strong >= 1 || weak >= 2 || (weak >= 1 && accents)) return 'other'
  return 'en'
}

/**
 * Read the categories and language off an AudioBook Bay upload page
 * (Category: <a rel="category tag">History</a>, ... Language: <span itemprop='inLanguage'>English</span>)
 */
function parseAbbPage(html) {
  const decode = (t) => t.replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;/g, "'").replace(/&nbsp;/g, ' ').trim()
  const genres = [...new Set([...html.matchAll(/rel="category tag"[^>]*>([^<]+)</g)].map((m) => decode(m[1])).filter(Boolean))]
  const lang = html.match(/itemprop=['"]inLanguage['"][^>]*>([^<]+)</)
  return { genres, language: lang ? decode(lang[1]) : null }
}

/** Guess whether an Audible edition is a dramatisation */
function guessEditionType(edition) {
  const text = [edition.title, edition.subtitle, edition.publisher, edition.narrator].join(' ')
  if (DRAMA_RX.test(text)) return 'drama'
  const narrators = (edition.narrator || '').split(',').filter((n) => n.trim())
  if (narrators.length >= 5) return 'drama'
  return 'reading'
}

/**
 * Minimal Deluge Web JSON-RPC client (cookie session, re-login on expiry)
 */
class DelugeClient {
  constructor(url, password) {
    this.url = url
    this.password = password
    this.cookie = null
    this.id = 0
  }

  async rawCall(method, params) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: JSON.stringify({ method, params, id: ++this.id }),
      signal: AbortSignal.timeout(30000)
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) this.cookie = setCookie.split(';')[0]
    if (!res.ok) throw new Error(`Deluge HTTP ${res.status}`)
    return res.json()
  }

  async login() {
    this.cookie = null
    const res = await this.rawCall('auth.login', [this.password])
    if (!res.result) throw new Error('Deluge login failed')
    const connected = await this.rawCall('web.connected', [])
    if (!connected.result) {
      const hosts = await this.rawCall('web.get_hosts', [])
      const hostId = hosts.result?.[0]?.[0]
      if (!hostId) throw new Error('Deluge web UI has no daemon to connect to')
      await this.rawCall('web.connect', [hostId])
    }
  }

  async call(method, params = []) {
    if (!this.cookie) await this.login()
    let res = await this.rawCall(method, params)
    if (res.error && /not authenticated/i.test(res.error.message || '')) {
      await this.login()
      res = await this.rawCall(method, params)
    }
    if (res.error) throw new Error(`Deluge ${method}: ${res.error.message}`)
    return res.result
  }
}

class AudiobookFetchManager {
  constructor() {
    /** @type {Object|null} */
    this.config = null
    /** @type {DelugeClient|null} */
    this.deluge = null
    /** ApiRouter instance, needed by Scanner.quickMatchLibraryItem */
    this.apiRouter = null
    /** requestId -> { at, results } */
    this.searchCache = new Map()
    this.pollTimer = null
    this.polling = false
    this.feedTimer = null
    this.feedChecking = false
    /** { feedSeenAt, feedCheckedAt } persisted in STATE_PATH */
    this.state = {}
  }

  get enabled() {
    return !!this.config
  }

  /**
   * @param {import('../routers/ApiRouter')} apiRouter
   */
  async init(apiRouter) {
    this.apiRouter = apiRouter
    try {
      // Columns added after the table was first created (sync() does not alter tables)
      const queryInterface = Database.sequelize.getQueryInterface()
      const columns = await queryInterface.describeTable('audiobookRequests')
      if (!columns.extras) await queryInterface.addColumn('audiobookRequests', 'extras', { type: DataTypes.JSON })
      const feedColumns = await queryInterface.describeTable('audiobookFeedItems').catch(() => null)
      if (feedColumns && !feedColumns.info) await queryInterface.addColumn('audiobookFeedItems', 'info', { type: DataTypes.JSON })
      if (feedColumns && !feedColumns.genres) await queryInterface.addColumn('audiobookFeedItems', 'genres', { type: DataTypes.JSON })
      if (feedColumns && !feedColumns.kind) await queryInterface.addColumn('audiobookFeedItems', 'kind', { type: DataTypes.STRING, defaultValue: 'audio' })
      if (feedColumns && !feedColumns.grabStatus) await queryInterface.addColumn('audiobookFeedItems', 'grabStatus', { type: DataTypes.STRING })
      if (feedColumns && !feedColumns.grab) await queryInterface.addColumn('audiobookFeedItems', 'grab', { type: DataTypes.JSON })
      if (feedColumns && !feedColumns.cleanupPending) await queryInterface.addColumn('audiobookFeedItems', 'cleanupPending', { type: DataTypes.BOOLEAN, defaultValue: false })
    } catch (error) {
      Logger.error('[AudiobookFetchManager] Could not update the audiobookRequests table:', error.message)
    }
    try {
      if (!(await fs.pathExists(CONFIG_PATH))) {
        Logger.info(`[AudiobookFetchManager] No ${CONFIG_PATH} - audiobook fetching disabled`)
        return
      }
      this.config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'))
      this.deluge = new DelugeClient(this.config.deluge.url, this.config.deluge.password)
      Logger.info(`[AudiobookFetchManager] Enabled for ${this.config.libraryIds.length} library(s), ${this.config.jackett.indexers.length} indexer(s)`)
      this.state = (await fs.pathExists(STATE_PATH)) ? JSON.parse(await fs.readFile(STATE_PATH, 'utf8')) : {}
      if (this.feedIndexers.length) {
        this.feedTimer = setInterval(() => this.checkFeed(), FEED_POLL_MS)
        setTimeout(() => this.checkFeed(), 60 * 1000)
      }
      const active = await Database.audiobookRequestModel.count({ where: { status: ACTIVE } })
      const cleanup = await Database.audiobookRequestModel.count({ where: { cleanupPending: true } })
      const ebookActive = await Database.audiobookFeedItemModel.count({ where: { [Op.or]: [{ grabStatus: ACTIVE }, { cleanupPending: true }] } })
      if (active || cleanup || ebookActive) this.startPolling()
    } catch (error) {
      this.config = null
      Logger.error(`[AudiobookFetchManager] Failed to load ${CONFIG_PATH}:`, error.message)
    }
  }

  isFetchLibrary(libraryId) {
    return this.enabled && this.config.libraryIds.includes(libraryId)
  }

  //
  // Editions (Audible)
  //

  /**
   * @param {string} title
   * @param {string} author
   * @returns {Promise<Object[]>} Audible results with a guessed editionType
   */
  async searchEditions(title, author) {
    const results = (await BookFinder.audible.search(title, author || '', null, '', 15000)) || []
    return results.map((edition) => ({ ...edition, guessedEditionType: guessEditionType(edition) }))
  }

  //
  // Release search + scoring
  //

  /**
   * @param {import('../models/AudiobookRequest')} request
   */
  async searchReleases(request) {
    const edition = request.edition || {}
    const title = mainTitle(edition.title)
    const lastNames = authorLastNames(edition.author)
    const queries = [`${title} ${lastNames[0] || ''}`.trim(), title]
    // Drama releases are often named after the producer rather than the author
    if (request.editionType === 'drama') queries.push(`${title} ${producerOf([edition.publisher, edition.title, edition.subtitle].join(' ')) || 'drama'}`)
    const uniqueQueries = [...new Set(queries)]

    const { url, apiKey } = this.config.jackett
    const indexers = this.config.jackett.indexers.filter((i) => i.kind !== 'ebook')
    const errors = []
    const raw = []
    await Promise.all(
      indexers.map(async (indexer) => {
        const integration = {
          name: indexer.name,
          url: `${url.replace(/\/$/, '')}/api/v2.0/indexers/${indexer.id}/results/torznab/api`,
          apiKey,
          categories: indexer.categories || []
        }
        for (const query of uniqueQueries) {
          try {
            const { results } = await JackettController.searchIntegration(integration, query)
            results.forEach((r) => raw.push({ ...r, indexerId: indexer.id, label: indexer.label, lastResort: !!indexer.lastResort }))
          } catch (error) {
            errors.push(`${indexer.name}: ${error.message}`)
          }
        }
      })
    )

    // Dedupe: same info hash, or same indexer + title + size
    const seen = new Map()
    for (const r of raw) {
      const hash = (r.infoHash || hashFromMagnet(r.magnetUrl) || '').toLowerCase()
      const key = hash || `${r.indexerId}|${r.title}|${r.size}`
      if (!seen.has(key)) seen.set(key, { ...r, infoHash: hash })
    }

    const results = [...seen.values()].map((r, i) => ({ ...r, ...this.scoreRelease(request, r), key: String(i) }))
    results.sort((a, b) => a.rejected - b.rejected || a.lastResort - b.lastResort || b.rawScore - a.rawScore || b.seeders - a.seeders)

    this.searchCache.set(request.id, { at: Date.now(), results })
    return {
      results: results.map(({ key, title, indexer, integration, size, seeders, peers, pubDate, score, reasons, rejected, lastResort }) => ({
        key,
        title,
        indexer: integration || indexer,
        size,
        seeders,
        peers,
        pubDate,
        score,
        reasons,
        rejected,
        lastResort
      })),
      errors: [...new Set(errors)],
      queries: uniqueQueries
    }
  }

  /**
   * Score a release against the wanted edition. Hard problems reject it (still listed, collapsed);
   * soft ones lower the score. Reasons are shown in the UI.
   *
   * @param {import('../models/AudiobookRequest')} request
   * @param {Object} release Jackett result
   * @returns {{score:number, reasons:{text:string, good:boolean}[], rejected:boolean}}
   */
  scoreRelease(request, release) {
    const edition = request.edition || {}
    const name = release.title || ''
    const nameTokens = new Set(tokens(name))
    const reasons = []
    let score = 50
    let rejected = false
    const add = (delta, text) => {
      score += delta
      reasons.push({ text, good: delta >= 0 })
    }
    const reject = (text) => {
      rejected = true
      reasons.push({ text, good: false })
    }

    // Blocklist
    const blocklist = request.blocklist || []
    if ((release.infoHash && blocklist.includes(release.infoHash)) || blocklist.includes(name)) reject('Blocklisted (failed or rejected before)')

    // Title words
    const wanted = tokens(mainTitle(edition.title))
    if (wanted.length) {
      const hit = wanted.filter((t) => nameTokens.has(t)).length
      if (hit === wanted.length) add(20, 'Title matches')
      else if (hit / wanted.length >= 0.75) add(5, `Title mostly matches (${hit}/${wanted.length} words)`)
      else reject(`Title doesn't match (${hit}/${wanted.length} words)`)
    }

    // Author
    const lastNames = authorLastNames(edition.author)
    if (lastNames.length) {
      if (lastNames.some((n) => nameTokens.has(n))) add(10, 'Author named')
      else add(-5, 'Author not in name')
    }

    // Edition: reading vs drama
    const isDramaName = DRAMA_RX.test(name)
    if (request.editionType === 'drama') {
      if (isDramaName) add(15, 'Looks like a dramatisation')
      else add(-25, 'No sign it is a dramatisation')
      const wantedProducer = producerOf([edition.publisher, edition.title, edition.subtitle].join(' '))
      const releaseProducer = producerOf(name)
      if (wantedProducer && releaseProducer === wantedProducer) add(10, `Same production (${wantedProducer})`)
      else if (wantedProducer && releaseProducer) add(-20, `Different production (${releaseProducer}, not ${wantedProducer})`)
    } else if (DRAMA_STRONG_RX.test(name)) {
      reject('Looks like a dramatisation, not a reading')
    } else if (isDramaName) {
      add(-10, 'Mentions BBC (may be a dramatisation)')
    }

    // Collections: fine as a last resort, but a single-book release should win
    const editionText = [edition.title, edition.subtitle].join(' ')
    if (COLLECTION_RX.test(name) && !COLLECTION_RX.test(editionText)) add(-20, 'Looks like a collection of several books')

    // Abridged
    if (/\babridged\b/i.test(name) && !/unabridged/i.test(name) && !edition.abridged) add(-30, 'Abridged')

    // Ebook-only fakes, films and TV
    const hasAudioHint = AUDIO_HINT_RX.test(name)
    if (EBOOK_RX.test(name) && !hasAudioHint) reject('Looks like an ebook')
    const cats = release.categories || []
    const videoCategory = cats.some((c) => (c >= 2000 && c < 3000) || (c >= 5000 && c < 6000)) && !cats.some((c) => c >= 3000 && c < 4000)
    if (!STRONG_AUDIO_RX.test(name) && (VIDEO_RX.test(name) || (videoCategory && !hasAudioHint))) reject('Looks like a film or TV release')

    // Size vs runtime
    const runtimeMin = edition.duration || 0
    if (runtimeMin && release.size) {
      const minBytes = runtimeMin * 60 * 3000 // 24 kbps floor
      const maxLossy = runtimeMin * 60 * 40000 // 320 kbps
      if (release.size < minBytes * 0.8) reject(`Too small (${formatSize(release.size)}) for ${formatRuntime(runtimeMin)}`)
      else if (release.size > maxLossy * 1.5) add(-15, `Much bigger than expected (${formatSize(release.size)}) - collection or lossless?`)
      else add(5, `Size fits ${formatRuntime(runtimeMin)}`)
    }

    // Seeders
    if (!release.seeders) add(-20, 'No seeders')
    else add(Math.min(15, Math.round(Math.log2(release.seeders + 1) * 3)), `${release.seeders} seeders`)

    if (release.lastResort) reasons.push({ text: 'Last-resort indexer', good: false })

    // rawScore orders results; the shown score is capped at 100
    return { score: Math.max(0, Math.min(100, score)), rawScore: score, reasons, rejected }
  }

  //
  // Grab
  //

  /**
   * @param {import('../models/AudiobookRequest')} request
   * @param {string} key result key from the last search
   */
  async grab(request, key) {
    const cached = this.searchCache.get(request.id)
    if (!cached || Date.now() - cached.at > SEARCH_CACHE_MS) throw new Error('Search results expired - search again')
    const release = cached.results.find((r) => r.key === key)
    if (!release) throw new Error('Release not found - search again')
    return this.grabRelease(request, release)
  }

  /**
   * Send a release to Deluge for this request.
   * release: { title, integration, indexerId, label, magnetUrl, downloadUrl, infoHash, size, seeders }
   */
  async grabRelease(request, release) {
    if (ACTIVE.includes(request.status)) throw new Error('Something is already being fetched for this book')
    const hash = await this.sendToDeluge(release, request.id)

    await request.update({
      status: 'grabbed',
      statusMessage: null,
      progress: 0,
      torrentHash: hash,
      torrentName: null,
      importedPath: null,
      release: { title: release.title, indexer: release.integration, indexerId: release.indexerId, size: release.size, seeders: release.seeders, infoHash: hash, label: release.label }
    })
    Logger.info(`[AudiobookFetchManager] Grabbed "${release.title}" (${release.integration}) for "${request.edition?.title}"`)
    this.emitUpdate(request)
    this.startPolling()
    return request
  }

  /**
   * Add a release to Deluge on the seedbox with its label; returns the info hash
   * release: { magnetUrl, downloadUrl, infoHash, label }
   */
  async sendToDeluge(release, fileId) {
    let magnet = release.magnetUrl || null
    let torrentB64 = null
    if (!magnet && release.downloadUrl) {
      const jackettBase = this.config.jackett.url.replace(/\/$/, '')
      if (!release.downloadUrl.startsWith(jackettBase)) throw new Error('Unexpected download URL')
      const res = await fetch(release.downloadUrl, { redirect: 'manual', signal: AbortSignal.timeout(60000) })
      const location = res.headers.get('location') || ''
      if (res.status >= 300 && res.status < 400 && location.startsWith('magnet:')) {
        magnet = location
      } else if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.slice(0, 7).toString() === 'magnet:') magnet = buf.toString().trim()
        else torrentB64 = buf.toString('base64')
      } else {
        throw new Error(`Could not fetch the torrent (HTTP ${res.status})`)
      }
    }
    if (!magnet && !torrentB64) throw new Error('Release has no magnet or torrent')

    let hash = null
    try {
      hash = magnet ? await this.deluge.call('core.add_torrent_magnet', [magnet, {}]) : await this.deluge.call('core.add_torrent_file', [`${fileId}.torrent`, torrentB64, {}])
    } catch (error) {
      if (!/already/i.test(error.message)) throw error
    }
    hash = (hash || release.infoHash || hashFromMagnet(magnet) || '').toLowerCase()
    if (!hash) throw new Error('Deluge did not return a torrent hash')

    try {
      await this.deluge.call('label.set_torrent', [hash, release.label])
    } catch (error) {
      // Label missing: create it once (seeding rules are set on the seedbox, see notes)
      await this.deluge.call('label.add', [release.label]).catch(() => {})
      await this.deluge.call('label.set_torrent', [hash, release.label])
    }
    return hash
  }

  //
  // Feed of new uploads (AudioBook Bay, TorrentDay...)
  //

  get feedIndexers() {
    return (this.config?.jackett?.indexers || []).filter((i) => i.feed)
  }

  async saveState(changes) {
    this.state = { ...this.state, ...changes }
    await fs.writeFile(STATE_PATH, JSON.stringify(this.state, null, 2)).catch((e) => Logger.warn(`[AudiobookFetchManager] Could not save state: ${e.message}`))
  }

  /** Pull the newest uploads from each feed indexer and store the ones not seen before */
  async checkFeed() {
    if (this.feedChecking || !this.enabled) return
    this.feedChecking = true
    let added = 0
    try {
      const { url, apiKey } = this.config.jackett
      for (const indexer of this.feedIndexers) {
        const integration = {
          name: indexer.name,
          url: `${url.replace(/\/$/, '')}/api/v2.0/indexers/${indexer.id}/results/torznab/api`,
          apiKey,
          categories: indexer.categories || []
        }
        let results = []
        try {
          ;({ results } = await JackettController.searchIntegration(integration, '', null, 120000))
        } catch (error) {
          Logger.warn(`[AudiobookFetchManager] Feed check of ${indexer.name} failed: ${error.message}`)
          continue
        }
        let rows = results.map((r) => {
          const hash = (r.infoHash || hashFromMagnet(r.magnetUrl) || '').toLowerCase()
          const kind = indexer.kind === 'ebook' ? 'ebook' : 'audio'
          const parsed = kind === 'ebook' ? parseEbookName(r.title) : parseReleaseName(r.title, indexer.nameFormat)
          return {
            kind,
            key: `${indexer.id}:${hash || r.guid || r.title}`,
            indexerId: indexer.id,
            indexerName: indexer.name,
            lastResort: !!indexer.lastResort,
            name: r.title,
            ...parsed,
            language: detectLanguage(r.title, parsed.bookTitle),
            size: r.size || 0,
            seeders: r.seeders || 0,
            publishedAt: r.pubDate ? new Date(r.pubDate) : new Date(),
            release: { magnetUrl: r.magnetUrl || null, downloadUrl: r.downloadUrl || null, infoHash: hash || null, label: indexer.label }
          }
        })
        if (indexer.kind === 'ebook') rows = rows.filter((r) => isEbookRelease(r.name))
        if (!rows.length) continue
        const existing = new Set((await Database.audiobookFeedItemModel.findAll({ where: { key: rows.map((r) => r.key) }, attributes: ['key'] })).map((r) => r.key))
        // TorrentDay's list goes back months; only keep what is inside the window
        const oldest = Date.now() - FEED_KEEP_DAYS * 24 * 3600 * 1000
        const fresh = rows.filter((r) => !existing.has(r.key) && r.publishedAt.getTime() >= oldest)
        if (fresh.length) await Database.audiobookFeedItemModel.bulkCreate(fresh)
        added += fresh.length
      }
      const cutoff = new Date(Date.now() - FEED_KEEP_DAYS * 24 * 3600 * 1000)
      await Database.audiobookFeedItemModel.destroy({ where: { publishedAt: { [Op.lt]: cutoff }, requestId: null } })
      await this.saveState({ feedCheckedAt: new Date().toISOString() })
      await this.classifyFeed()
      await this.enrichFeed()
      if (added) {
        Logger.info(`[AudiobookFetchManager] Feed: ${added} new upload(s)`)
        SocketAuthority.adminEmitter('audiobook_feed_updated', { added })
      }
    } catch (error) {
      Logger.error('[AudiobookFetchManager] Feed check failed:', error)
    } finally {
      this.feedChecking = false
    }
    return added
  }

  /**
   * The genre(s) an upload is filed under. A feed indexer with a fixed genre (config "genre",
   * or its name for a last-resort indexer like TorrentDay) puts every upload in that one genre.
   * AudioBook Bay uploads get the site's own categories and language from the upload page,
   * which Jackett does not pass on. null = not classified yet (retried next check).
   */
  async classifyFeed(limit = 60) {
    const indexers = Object.fromEntries(this.feedIndexers.filter((i) => i.kind !== 'ebook').map((i) => [i.id, i]))
    // Ebook rows get their genres from the Audible/Google lookup in enrichFeed
    const items = await Database.audiobookFeedItemModel.findAll({ where: { genres: null, kind: 'audio' }, order: [['publishedAt', 'DESC']], limit })
    let classified = 0
    for (const item of items) {
      const indexer = indexers[item.indexerId]
      const fixed = indexer && (indexer.genre || (indexer.lastResort ? indexer.name : null))
      if (fixed) {
        await item.update({ genres: [fixed] })
        classified++
        continue
      }
      const pageUrl = item.key.slice(item.indexerId.length + 1)
      if (item.indexerId !== 'audiobookbay' || !/^https?:\/\//.test(pageUrl)) {
        await item.update({ genres: [] })
        continue
      }
      try {
        const { data } = await axios.get(pageUrl, { timeout: 30000, responseType: 'text', headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64)' } })
        const { genres, language } = parseAbbPage(String(data))
        const changes = { genres }
        if (language) changes.language = /^english$/i.test(language) ? 'en' : 'other'
        await item.update(changes)
        classified++
      } catch (error) {
        Logger.debug(`[AudiobookFetchManager] Could not read ${pageUrl}: ${error.message}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 1000)) // be gentle with the site
    }
    if (classified) Logger.info(`[AudiobookFetchManager] Feed: filed ${classified} upload(s) under genres`)
  }

  /**
   * Look feed uploads up on Audible for a cover and a short description. Only confident
   * matches are kept (title words, plus the author when the name has one); misses are
   * remembered so they are not looked up again.
   */
  async enrichFeed(limit = 150) {
    const items = await Database.audiobookFeedItemModel.findAll({ where: { info: null, language: 'en' }, order: [['publishedAt', 'DESC']], limit })
    let found = 0
    for (const item of items) {
      let info = { none: true }
      try {
        const lookup = async (rawTitle, author) => {
          const title = mainTitle(rawTitle).replace(/\b(series|books?)\s*\d+.*$/i, '').trim() || rawTitle
          const results = (await BookFinder.audible.search(title, author || '', null, '', 15000)) || []
          const wanted = new Set(tokens(title))
          const lastNames = authorLastNames(author)
          let best = null
          for (const r of results.slice(0, 6)) {
            const have = new Set(tokens(mainTitle(r.title)))
            const shared = [...wanted].filter((t) => have.has(t)).length
            const jaccard = shared / new Set([...wanted, ...have]).size || 0
            const authorOk = !lastNames.length || lastNames.some((n) => tokens(r.author || '').includes(n))
            const need = author ? 0.5 : 0.75
            if (jaccard >= need && authorOk && (!best || jaccard > best.jaccard)) best = { r, jaccard }
          }
          return { best, title }
        }
        let { best, title } = await lookup(item.bookTitle, item.author)
        if (item.kind === 'ebook' && !item.author) {
          // Find where the author ends; keep the best guess for display even without a match
          const splits = authorSplits(item.bookTitle)
          for (const split of splits) {
            if (best) break
            ;({ best, title } = await lookup(split.title, split.author))
            if (best) await item.update({ author: split.author, bookTitle: split.title })
          }
          // No match: the first split ("A and B" authors, else two words) is the likeliest
          if (!best && splits[0]) await item.update({ author: splits[0].author, bookTitle: splits[0].title })
        }
        if (best) {
          const r = best.r
          const text = (r.description || '')
            .replace(/<br\s*\/?>|<\/p>/gi, ' ')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&rsquo;|&lsquo;/g, "'")
            .replace(/\s+/g, ' ')
            .trim()
          info = { asin: r.asin, title: r.title, author: r.author || null, cover: r.cover || null, description: text.length > 600 ? text.slice(0, 597).replace(/\s+\S*$/, '') + '...' : text, narrator: r.narrator || null, duration: r.duration || 0, genres: r.genres || [] }
          found++
        } else if (item.kind === 'ebook' && Database.serverSettings?.googleBooksApiKey) {
          // Ebooks without an audiobook edition: Google Books (needs an API key; the shared quota is always exhausted)
          const g = ((await BookFinder.googleBooks.search(title, item.author || '', 15000)) || [])[0]
          const have = new Set(tokens(mainTitle(g?.title || '')))
          const shared = [...new Set(tokens(title))].filter((t) => have.has(t)).length
          if (g && shared / new Set([...tokens(title), ...have]).size >= 0.5) {
            const text = (g.description || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
            info = { title: g.title, author: g.author || null, cover: g.cover || null, description: text.length > 600 ? text.slice(0, 597).replace(/\s+\S*$/, '') + '...' : text, genres: (g.genres || []).map((x) => x.split(' / ').pop()) }
            found++
          }
        }
      } catch (error) {
        Logger.debug(`[AudiobookFetchManager] Feed lookup of "${item.bookTitle}" failed: ${error.message}`)
        continue // try again next time
      }
      const changes = { info }
      if (item.kind === 'ebook') changes.genres = info.genres || []
      await item.update(changes)
      await new Promise((resolve) => setTimeout(resolve, 300)) // be gentle with Audible
    }
    if (items.length) {
      Logger.info(`[AudiobookFetchManager] Feed: looked up ${items.length} upload(s) on Audible, ${found} matched`)
      if (found) SocketAuthority.adminEmitter('audiobook_feed_updated', { enriched: found })
    }
  }

  /**
   * Grab a feed upload for a request (the edition was just chosen for it)
   *
   * @param {import('../models/AudiobookRequest')} request
   * @param {import('../models/AudiobookFeedItem')} item
   */
  async grabFeedItem(request, item) {
    await this.grabRelease(request, {
      title: item.name,
      integration: item.indexerName,
      indexerId: item.indexerId,
      label: item.release?.label,
      magnetUrl: item.release?.magnetUrl,
      downloadUrl: item.release?.downloadUrl,
      infoHash: item.release?.infoHash,
      size: item.size,
      seeders: item.seeders
    })
    await item.update({ requestId: request.id })
  }

  //
  // Ebooks from the feed: grab into a library picked at grab time, then the same
  // seedbox -> staging -> library path as audiobooks, with the state kept on the feed row
  //

  /**
   * @param {import('../models/AudiobookFeedItem')} item
   * @param {string} libraryId
   */
  async grabEbook(item, libraryId) {
    if (item.kind !== 'ebook') throw new Error('Not an ebook upload')
    if (ACTIVE.includes(item.grabStatus)) throw new Error('Already being fetched')
    const library = await Database.libraryModel.findByIdWithFolders(libraryId)
    if (!library || library.mediaType !== 'book' || library.settings?.articlesLibrary) throw new Error('Choose a book library')
    if (!library.libraryFolders?.[0]) throw new Error('That library has no folder')
    const hash = await this.sendToDeluge({ ...item.release, title: item.name }, item.id)
    await item.update({ grabStatus: 'grabbed', cleanupPending: false, grab: { libraryId, torrentHash: hash, torrentName: null, progress: 0, statusMessage: null } })
    Logger.info(`[AudiobookFetchManager] Grabbed ebook "${item.name}" for library "${library.name}"`)
    this.emitEbook(item)
    this.startPolling()
  }

  emitEbook(item) {
    SocketAuthority.adminEmitter('audiobook_feed_item_updated', item.toJSONForClient())
  }

  async setEbookStatus(item, grabStatus, statusMessage, extra = {}) {
    const grab = { ...(item.grab || {}), statusMessage, ...extra }
    if (item.grabStatus === grabStatus && JSON.stringify(item.grab) === JSON.stringify(grab)) return
    await item.update({ grabStatus, grab })
    this.emitEbook(item)
  }

  /**
   * @param {import('../models/AudiobookFeedItem')} item
   * @param {Object} [torrent] Deluge status
   */
  async pollEbook(item, torrent) {
    const grab = item.grab || {}
    if (item.cleanupPending && !ACTIVE.includes(item.grabStatus)) {
      if (!torrent) return item.update({ cleanupPending: false })
      if (torrent.state === 'Paused' && torrent.progress >= 100) {
        await this.deluge.call('core.remove_torrent', [grab.torrentHash, true])
        Logger.info(`[AudiobookFetchManager] Removed "${torrent.name}" from the seedbox after seeding`)
        await item.update({ cleanupPending: false })
      }
      return
    }
    if (item.grabStatus === 'grabbed' || item.grabStatus === 'downloading') {
      if (!torrent) return this.setEbookStatus(item, 'failed', 'Torrent is no longer on the seedbox')
      if (torrent.progress >= 100) return this.setEbookStatus(item, 'syncing', 'Waiting for the seedbox sync', { torrentName: torrent.name, progress: 1 })
      const message = torrent.state === 'Downloading' ? `${Math.round(torrent.progress)}%` : torrent.state
      return this.setEbookStatus(item, 'downloading', message, { torrentName: torrent.name, progress: torrent.progress / 100 })
    }
    if (item.grabStatus === 'syncing' || item.grabStatus === 'importing') {
      if (grab.torrentName && (await fs.pathExists(Path.join(this.config.stagingPath, grab.torrentName)))) await this.importEbook(item)
    }
  }

  /**
   * File the ebook as <Author>/<Title>/<Title> - <Author>.epub (the layout the ebook
   * libraries already use) and scan it in; retail EPUBs carry their own metadata and cover.
   *
   * @param {import('../models/AudiobookFeedItem')} item
   */
  async importEbook(item) {
    this.importing = this.importing || new Set()
    if (this.importing.has(item.id)) return
    this.importing.add(item.id)
    try {
      await this.setEbookStatus(item, 'importing', 'Filing into the library')
      const grab = item.grab
      const source = Path.join(this.config.stagingPath, grab.torrentName)
      const stat = await fs.stat(source)
      const files = stat.isDirectory() ? await this.walk(source) : [source]
      const rank = (f) => EBOOK_EXT.indexOf(Path.extname(f).toLowerCase())
      const books = files.filter((f) => rank(f) >= 0)
      if (!books.length) throw new Error(`Release has no ebook file (${files.length} other files)`)
      books.sort((a, b) => rank(a) - rank(b))
      const file = books[0]

      const library = await Database.libraryModel.findByIdWithFolders(grab.libraryId)
      const folder = library?.libraryFolders?.[0]
      if (!folder) throw new Error('Library not found')
      const author = sanitizeFilename(((item.info?.author || item.author || 'Unknown Author').split(',')[0] || '').trim() || 'Unknown Author')
      const title = sanitizeFilename(mainTitle(item.info?.title || item.bookTitle) || item.bookTitle || 'Unknown Title')
      const authorDir = await this.existingDir(folder.path, author)
      const dest = grab.importedPath || (await this.uniqueDest(Path.join(authorDir, title)))
      await item.update({ grab: { ...item.grab, importedPath: dest } })
      const target = Path.join(dest, `${title} - ${author}${Path.extname(file).toLowerCase()}`)
      Watcher.addIgnoreDir(dest)
      try {
        await fs.ensureDir(dest)
        if (!(await fs.pathExists(target))) await fs.move(file, target)
        await this.fixOwnership(dest, folder.path)
      } finally {
        Watcher.removeIgnoreDir(dest)
      }

      let libraryItem = await Database.libraryItemModel.findOne({ where: { path: dest } })
      if (!libraryItem) libraryItem = await LibraryItemScanner.scanPotentialNewLibraryItem(dest, library, folder, false)
      if (!libraryItem) throw new Error(`Bookfire did not recognise ${Path.basename(dest)} as a book`)
      if (Database.serverSettings?.googleBooksApiKey) {
        // Fill in what the EPUB lacks (description, genres...) without replacing what it has
        try {
          const expanded = await Database.libraryItemModel.getExpandedById(libraryItem.id)
          await Scanner.quickMatchLibraryItem(this.apiRouter, expanded, { provider: 'google', title: item.info?.title || item.bookTitle, author: item.info?.author || item.author, overrideCover: false, overrideDetails: false })
        } catch (error) {
          Logger.warn(`[AudiobookFetchManager] Google match for "${title}" failed: ${error.message}`)
        }
      }

      if (await fs.pathExists(source)) await fs.remove(source)
      let cleanupPending = false
      if (item.release?.label === 'torrentday-arr') cleanupPending = true
      else await this.deluge.call('core.remove_torrent', [grab.torrentHash, true]).catch((e) => Logger.warn(`[AudiobookFetchManager] Could not remove torrent: ${e.message}`))
      await item.update({ cleanupPending })
      await this.setEbookStatus(item, 'done', `Filed in ${library.name}`, { libraryItemId: libraryItem.id })
      Logger.info(`[AudiobookFetchManager] Imported ebook "${item.name}" into ${target}`)
    } catch (error) {
      Logger.error(`[AudiobookFetchManager] Import of ebook "${item.name}" failed:`, error)
      await this.setEbookStatus(item, 'failed', `Import failed: ${error.message}`)
    } finally {
      this.importing.delete(item.id)
    }
  }

  //
  // Polling: seedbox progress, staging arrival, import, seedbox cleanup
  //

  startPolling() {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => this.poll(), POLL_MS)
    setTimeout(() => this.poll(), 2000)
  }

  stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  async poll() {
    if (this.polling || !this.enabled) return
    this.polling = true
    try {
      const requests = await Database.audiobookRequestModel.findAll({
        where: { [Op.or]: [{ status: ACTIVE }, { cleanupPending: true }] }
      })
      const ebookGrabs = await Database.audiobookFeedItemModel.findAll({
        where: { [Op.or]: [{ grabStatus: ACTIVE }, { cleanupPending: true }] }
      })
      if (!requests.length && !ebookGrabs.length) return this.stopPolling()

      const hashes = [...requests.map((r) => r.torrentHash), ...ebookGrabs.map((i) => i.grab?.torrentHash)].filter(Boolean)
      let torrents = {}
      try {
        torrents = hashes.length ? await this.deluge.call('core.get_torrents_status', [{ id: hashes }, ['name', 'state', 'progress', 'ratio', 'download_payload_rate', 'eta', 'total_wanted']]) : {}
      } catch (error) {
        Logger.warn(`[AudiobookFetchManager] Deluge poll failed: ${error.message}`)
        return
      }

      for (const request of requests) {
        try {
          await this.pollRequest(request, torrents[request.torrentHash])
        } catch (error) {
          Logger.error(`[AudiobookFetchManager] Poll of "${request.edition?.title}" failed:`, error)
        }
      }
      for (const item of ebookGrabs) {
        try {
          await this.pollEbook(item, torrents[item.grab?.torrentHash])
        } catch (error) {
          Logger.error(`[AudiobookFetchManager] Poll of ebook "${item.bookTitle}" failed:`, error)
        }
      }
    } finally {
      this.polling = false
    }
  }

  /**
   * @param {import('../models/AudiobookRequest')} request
   * @param {Object} [torrent] Deluge status, undefined if the torrent is not on the seedbox
   */
  async pollRequest(request, torrent) {
    // Seeding finished for a book that's already in the library (TorrentDay ratio rule)
    if (request.cleanupPending && !ACTIVE.includes(request.status)) {
      if (!torrent) return request.update({ cleanupPending: false })
      if (torrent.state === 'Paused' && torrent.progress >= 100) {
        await this.deluge.call('core.remove_torrent', [request.torrentHash, true])
        Logger.info(`[AudiobookFetchManager] Removed "${torrent.name}" from the seedbox after seeding`)
        await request.update({ cleanupPending: false })
      }
      return
    }

    if (request.status === 'grabbed' || request.status === 'downloading') {
      if (!torrent) {
        return this.setStatus(request, 'failed', 'Torrent is no longer on the seedbox')
      }
      if (torrent.state === 'Error') {
        return this.setStatus(request, request.status, `Seedbox reports an error for this torrent`, { torrentName: torrent.name })
      }
      if (torrent.progress >= 100) {
        return this.setStatus(request, 'syncing', 'Waiting for the seedbox sync to bring it down', { torrentName: torrent.name, progress: 1 })
      }
      const eta = torrent.eta > 0 ? `, ${formatRuntime(Math.round(torrent.eta / 60))} left` : ''
      const message = torrent.state === 'Downloading' ? `${Math.round(torrent.progress)}%${eta}` : torrent.state
      return this.setStatus(request, 'downloading', message, { torrentName: torrent.name, progress: torrent.progress / 100 })
    }

    if (request.status === 'syncing') {
      const stagingPath = Path.join(this.config.stagingPath, request.torrentName || '')
      if (request.torrentName && (await fs.pathExists(stagingPath))) {
        await this.importRequest(request)
      }
      return
    }

    if (request.status === 'importing') {
      // Interrupted import (server restart): try again
      await this.importRequest(request)
    }
  }

  async setStatus(request, status, statusMessage, extra = {}) {
    const changed = request.status !== status || request.statusMessage !== statusMessage || Object.keys(extra).some((k) => request[k] !== extra[k])
    if (!changed) return
    await request.update({ status, statusMessage, ...extra })
    this.emitUpdate(request)
  }

  emitUpdate(request) {
    SocketAuthority.adminEmitter('audiobook_request_updated', request.toJSONForClient())
  }

  //
  // Import
  //

  /**
   * Destination folder:
   *   reading in a series: <Author>/<Series>/<NN> - <Title>
   *   reading:             <Author>/<Title>
   *   drama:               <Author>/Audio Dramas/<Title>
   */
  async buildDestination(baseFolder, request) {
    const edition = request.edition || {}
    const authorDir = await this.existingDir(baseFolder, sanitizeFilename((edition.author || 'Unknown Author').split(',')[0].trim()))
    const title = sanitizeFilename(mainTitle(edition.title) || edition.title || 'Unknown Title')
    const series = edition.series?.[0]
    if (request.editionType === 'drama') return Path.join(authorDir, 'Audio Dramas', title)
    if (series?.series) {
      const seq = series.sequence ? `${/^\d+$/.test(series.sequence) ? series.sequence.padStart(2, '0') : series.sequence} - ` : ''
      const seriesDir = await this.existingDir(authorDir, sanitizeFilename(series.series))
      return Path.join(seriesDir, `${seq}${title}`)
    }
    return Path.join(authorDir, title)
  }

  /**
   * Reuse a folder that differs only in spacing/punctuation/case ("J.R.R. Tolkien" vs
   * "J. R. R. Tolkien") instead of creating a near-duplicate next to it
   */
  async existingDir(parent, name) {
    // "Dune" and "Dune Series" are the same series folder
    const keyOf = (n) => normalize(n).replace(/\b(series|saga|chronicles|cycle|sequence)\b/g, '').replace(/ /g, '') || normalize(n).replace(/ /g, '')
    const key = keyOf(name)
    if (await fs.pathExists(parent)) {
      for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
        if (entry.isDirectory() && keyOf(entry.name) === key) return Path.join(parent, entry.name)
      }
    }
    return Path.join(parent, name)
  }

  async walk(dir) {
    const out = []
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = Path.join(dir, entry.name)
      if (entry.isDirectory()) out.push(...(await this.walk(full)))
      else if (entry.isFile()) out.push(full)
    }
    return out
  }

  /**
   * Split a release into books ("units"). A torrent can be one book (chapters, disc folders)
   * or a collection: one folder per book, or one whole-book file (m4b, long mp3) per book.
   *
   * @param {string[]} audio absolute paths of the audio files
   * @param {string} sourceRoot
   * @returns {{name:string, root:string, files:string[]}[]}
   */
  splitUnits(audio, sourceRoot) {
    const isDisc = (name) => /(?:^|[^a-z])(?:cd|dis[ck])\s*\d{1,3}(?![0-9])/i.test(name)
    const groups = new Map()
    for (const file of audio) {
      const parts = Path.relative(sourceRoot, file).split(Path.sep)
      const key = parts.length > 1 ? parts[0] : ''
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(file)
    }
    const bookDirs = [...groups.keys()].filter((k) => k && !isDisc(k))
    if (bookDirs.length >= 2) {
      return [...groups.entries()].map(([key, files]) => ({ name: key || Path.basename(sourceRoot), root: key ? Path.join(sourceRoot, key) : sourceRoot, files }))
    }
    if (groups.size === 1 && audio.length >= 2) {
      // Candidates only: measureUnits decides whether these files are whole books or chapters
      return audio.map((file) => ({ name: Path.basename(file, Path.extname(file)), root: Path.dirname(file), files: [file], singleFile: true }))
    }
    return [{ name: Path.basename(sourceRoot), root: sourceRoot, files: audio }]
  }

  /** Audio length of each unit in minutes (ffprobe) */
  async measureUnits(units) {
    for (const unit of units) {
      let seconds = 0
      for (const file of unit.files) {
        const data = await prober.probe(file)
        if (!data?.error && data?.duration) seconds += data.duration
      }
      unit.durationMin = Math.round(seconds / 60)
    }
  }

  /** "Dune 03 - Children of Dune" -> "Children of Dune"; "Book 2 - X" -> "X" */
  unitTitle(name) {
    const m = /^(?:.*?\b)?\d{1,3}\s*[-–.:)]\s+(.+)$/.exec(name)
    return (m ? m[1] : name).trim()
  }

  /**
   * Is this release a collection of books, and which unit is the wanted edition?
   * Returns null for a single book.
   */
  async findCollection(units, edition) {
    if (units.length < 2 || !edition.duration) return null
    await this.measureUnits(units)
    const total = units.reduce((sum, u) => sum + u.durationMin, 0)
    if (total < edition.duration * 1.6) return null
    // Several short files are chapters of one long book, not separate books
    if (units[0].singleFile && !units.every((u) => /\.(m4b|m4a)$/i.test(u.files[0]) || u.durationMin >= 90)) return null

    const wanted = new Set(tokens(mainTitle(edition.title)))
    let best = null
    for (const unit of units) {
      const have = new Set(tokens(this.unitTitle(unit.name)))
      const shared = [...wanted].filter((t) => have.has(t)).length
      const jaccard = shared / new Set([...wanted, ...have]).size || 0
      const durationOff = Math.abs(unit.durationMin - edition.duration) / edition.duration
      const score = jaccard * 2 - durationOff
      if (jaccard >= 0.5 && durationOff <= 0.6 && (!best || score > best.score)) best = { unit, score }
    }
    return { chosen: best?.unit || null, units, total }
  }

  /**
   * Move one book's files into dest. Disc folders ("The Lord of the Rings Disc 3", "CD1") become
   * "Disc N", which Bookfire's scanner orders by number; other nesting is flattened with the folder
   * names as a filename prefix.
   */
  async moveUnit(files, unitRoot, dest, libraryRoot) {
    const plan = files.map((file) => {
      const parts = Path.relative(unitRoot, file).split(Path.sep)
      const base = parts[parts.length - 1]
      if (parts.length === 1) return { file, rel: base }
      const dirs = parts.slice(0, -1)
      const disc = dirs.length === 1 && /(?:^|[^a-z])(?:cd|dis[ck])\s*(\d{1,3})(?![0-9])/i.exec(dirs[0])
      if (disc) return { file, rel: Path.join(`Disc ${Number(disc[1])}`, base) }
      return { file, rel: `${dirs.join(' - ')} - ${base}` }
    })
    Watcher.addIgnoreDir(dest)
    try {
      for (const { file, rel } of plan) {
        const target = Path.join(dest, ...rel.split(Path.sep).map((part) => sanitizeFilename(part)))
        await fs.ensureDir(Path.dirname(target))
        if (!(await fs.pathExists(target)) && (await fs.pathExists(file))) await fs.move(file, target)
      }
      await this.fixOwnership(dest, libraryRoot)
    } finally {
      Watcher.removeIgnoreDir(dest)
    }
  }

  /**
   * Scan a filed folder as a new book (unless an earlier attempt already did) and match it.
   * matchData = exact Audible edition; without it, match by title on Audible.
   */
  async scanAndMatch(dest, library, folder, matchData, fallbackTitle) {
    let libraryItem = await Database.libraryItemModel.findOne({ where: { path: dest } })
    if (!libraryItem) libraryItem = await LibraryItemScanner.scanPotentialNewLibraryItem(dest, library, folder, false)
    if (!libraryItem) throw new Error(`Bookfire did not recognise ${Path.basename(dest)} as a book`)
    const expanded = await Database.libraryItemModel.getExpandedById(libraryItem.id)
    const options = { provider: 'audible', overrideCover: true, overrideDetails: true }
    if (matchData) options.matchData = matchData
    else options.title = fallbackTitle
    const match = await Scanner.quickMatchLibraryItem(this.apiRouter, expanded, options)
    if (match?.warning) Logger.warn(`[AudiobookFetchManager] Match warning for "${Path.basename(dest)}": ${match.warning}`)
    await this.removeFolderSeries(libraryItem.id, 'Audio Dramas')
    return libraryItem
  }

  async libraryFor(request) {
    const wishlistItem = request.wishlistItem || (await request.getWishlistItem())
    const library = await Database.libraryModel.findByIdWithFolders(wishlistItem.libraryId)
    const folder = library?.libraryFolders?.[0]
    if (!folder) throw new Error('Wish list library has no folder')
    return { library, folder }
  }

  async uniqueDest(dest, suffix) {
    return (await fs.pathExists(dest)) ? `${dest} (${suffix || Date.now()})` : dest
  }

  /**
   * @param {import('../models/AudiobookRequest')} request
   */
  async importRequest(request) {
    if (this.importing?.has(request.id)) return
    this.importing = this.importing || new Set()
    this.importing.add(request.id)
    try {
      await this.setStatus(request, 'importing', 'Filing into the library')
      const edition = request.edition || {}
      const source = Path.join(this.config.stagingPath, request.torrentName)
      const stat = await fs.stat(source)
      const files = stat.isDirectory() ? await this.walk(source) : [source]
      const sourceRoot = stat.isDirectory() ? source : Path.dirname(source)

      const audio = files.filter((f) => AUDIO_EXT.has(Path.extname(f).toLowerCase()))
      if (!audio.length) {
        const archives = files.filter((f) => ARCHIVE_EXT.has(Path.extname(f).toLowerCase()))
        const what = archives.length ? `only archives (${archives.map((f) => Path.basename(f)).slice(0, 3).join(', ')})` : `no audio files (${files.length} other files)`
        throw new Error(`Release has ${what}`)
      }
      const extrasFiles = files.filter((f) => KEEP_EXT.has(Path.extname(f).toLowerCase()))

      // One book, or a collection holding the wanted book plus others?
      let unitFiles = [...audio, ...extrasFiles]
      let unitRoot = sourceRoot
      let extras = []
      const collection = await this.findCollection(this.splitUnits(audio, sourceRoot), edition)
      if (collection) {
        if (!collection.chosen) {
          const names = collection.units.map((u) => this.unitTitle(u.name)).slice(0, 6).join(', ')
          throw new Error(`This torrent holds ${collection.units.length} books (${names}) and none clearly matches "${mainTitle(edition.title)}" (${formatRuntime(edition.duration)})`)
        }
        const chosen = collection.chosen
        unitRoot = chosen.singleFile ? Path.dirname(chosen.files[0]) : chosen.root
        unitFiles = chosen.singleFile ? chosen.files : [...chosen.files, ...extrasFiles.filter((f) => f.startsWith(chosen.root + Path.sep))]
        extras = collection.units
          .filter((u) => u !== chosen)
          .map((u) => ({
            name: u.name,
            title: this.unitTitle(u.name),
            durationMin: u.durationMin,
            root: Path.relative(this.config.stagingPath, u.singleFile ? Path.dirname(u.files[0]) : u.root),
            files: [...u.files, ...(u.singleFile ? [] : extrasFiles.filter((f) => f.startsWith(u.root + Path.sep)))].map((f) => Path.relative(this.config.stagingPath, f))
          }))
        Logger.info(`[AudiobookFetchManager] "${request.torrentName}" is a collection of ${collection.units.length} books (${formatRuntime(collection.total)}); filing "${chosen.name}", ${extras.length} left for review`)
      }

      const { library, folder } = await this.libraryFor(request)
      const dest = request.importedPath || (await this.uniqueDest(await this.buildDestination(folder.path, request), request.asin))
      await request.update({ importedPath: dest })
      await this.moveUnit(unitFiles, unitRoot, dest, folder.path)
      const libraryItem = await this.scanAndMatch(dest, library, folder, edition)

      // Staging leftovers (nfo, samples...) go unless other books from this torrent still wait there
      if (!extras.length && (await fs.pathExists(source))) await fs.remove(source)

      // Seedbox: public releases stop at ratio 0 and can go now; TorrentDay seeds to its ratio first
      let cleanupPending = false
      if (request.release?.label === 'torrentday-arr') cleanupPending = true
      else await this.deluge.call('core.remove_torrent', [request.torrentHash, true]).catch((e) => Logger.warn(`[AudiobookFetchManager] Could not remove torrent: ${e.message}`))

      await request.update({ libraryItemId: libraryItem.id, cleanupPending, extras: extras.length ? extras : null })
      const more = extras.length ? ` · ${extras.length} more book${extras.length === 1 ? '' : 's'} in this torrent` : ''
      await this.setStatus(request, 'done', `Filed in ${Path.relative(folder.path, dest)}${more}`)
      Logger.info(`[AudiobookFetchManager] Imported "${edition.title}" into ${dest}`)
    } catch (error) {
      Logger.error(`[AudiobookFetchManager] Import of "${request.edition?.title}" failed:`, error)
      await this.setStatus(request, 'failed', `Import failed: ${error.message}`)
    } finally {
      this.importing.delete(request.id)
    }
  }

  /**
   * File the other books of a collection, each as its own book matched on Audible by its
   * title and runtime (same ranking as the upload page).
   *
   * @param {import('../models/AudiobookRequest')} request
   */
  async importExtras(request) {
    const extras = request.extras || []
    if (!extras.length) throw new Error('No other books waiting from this torrent')
    const { library, folder } = await this.libraryFor(request)
    const author = (request.edition?.author || '').split(',')[0].trim()
    const filed = []
    const failed = []
    for (const extra of extras) {
      try {
        const results = await BookFinder.search({ media: { duration: (extra.durationMin || 0) * 60 } }, 'audible', extra.title, author, null, null, { maxFuzzySearches: 2 })
        const match = results?.[0] || null
        const pseudo = { edition: match || { title: extra.title, author: request.edition?.author }, editionType: request.editionType }
        const dest = await this.uniqueDest(await this.buildDestination(folder.path, pseudo), match?.asin)
        const files = extra.files.map((f) => Path.join(this.config.stagingPath, f))
        await this.moveUnit(files, Path.join(this.config.stagingPath, extra.root), dest, folder.path)
        await this.scanAndMatch(dest, library, folder, match, extra.title)
        filed.push(Path.relative(folder.path, dest))
        Logger.info(`[AudiobookFetchManager] Filed collection extra "${extra.name}" as ${dest}${match ? ` (Audible ${match.asin})` : ' (no Audible match)'}`)
      } catch (error) {
        Logger.error(`[AudiobookFetchManager] Filing extra "${extra.name}" failed:`, error)
        failed.push(extra)
      }
    }
    if (!failed.length) await this.removeStagingSource(request)
    await request.update({ extras: failed.length ? failed : null })
    await this.setStatus(request, request.status, `${request.statusMessage.split(' · ')[0]} · filed ${filed.length} more book${filed.length === 1 ? '' : 's'}${failed.length ? `, ${failed.length} failed` : ''}`)
    return { filed, failed: failed.map((f) => f.name) }
  }

  /** Drop the other books of a collection */
  async discardExtras(request) {
    await this.removeStagingSource(request)
    await request.update({ extras: null })
    await this.setStatus(request, request.status, `${request.statusMessage.split(' · ')[0]} · other books discarded`)
  }

  async removeStagingSource(request) {
    if (!request.torrentName) return
    const source = Path.join(this.config.stagingPath, request.torrentName)
    if (await fs.pathExists(source)) await fs.remove(source)
  }

  /** Make imported files match the rest of the library (the container runs as root) */
  async fixOwnership(dest, libraryRoot) {
    const owner = this.config.owner || (await fs.stat(libraryRoot))
    const set = async (p, mode) => {
      await fs.chown(p, owner.uid, owner.gid).catch(() => {})
      await fs.chmod(p, mode).catch(() => {})
    }
    const visit = async (dir) => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = Path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await visit(full)
          await set(full, 0o775)
        } else {
          await set(full, 0o664)
        }
      }
    }
    await visit(dest)
    // dest and any parent folders this import created (Author, Series, Audio Dramas)
    for (let dir = dest; dir.startsWith(libraryRoot + Path.sep); dir = Path.dirname(dir)) {
      await set(dir, 0o775)
    }
  }

  /** The folder layout makes the scanner read "Audio Dramas" as a series; drop it */
  async removeFolderSeries(libraryItemId, seriesName) {
    const item = await Database.libraryItemModel.getExpandedById(libraryItemId)
    const series = item?.media?.series?.find((s) => s.name === seriesName)
    if (!series) return
    await series.bookSeries.destroy()
    await this.apiRouter.checkRemoveEmptySeries([series.id])
    const refreshed = await Database.libraryItemModel.getExpandedById(libraryItemId)
    SocketAuthority.libraryItemEmitter('item_updated', refreshed)
  }

  //
  // Manual actions
  //

  /**
   * Give up on the current release: blocklist it, remove it from the seedbox (unless the book
   * was already filed), and go back to "wanted".
   *
   * @param {import('../models/AudiobookRequest')} request
   */
  async reset(request) {
    const blocklist = [...(request.blocklist || [])]
    if (request.status !== 'done') {
      if (request.release?.infoHash) blocklist.push(request.release.infoHash)
      if (request.release?.title) blocklist.push(request.release.title)
      if (request.torrentHash && this.deluge) await this.deluge.call('core.remove_torrent', [request.torrentHash, true]).catch(() => {})
      if (request.torrentName && (await fs.pathExists(Path.join(this.config.stagingPath, request.torrentName)))) {
        await fs.remove(Path.join(this.config.stagingPath, request.torrentName)).catch(() => {})
      }
    }
    await request.update({
      status: 'wanted',
      statusMessage: null,
      progress: 0,
      release: null,
      torrentHash: null,
      torrentName: null,
      importedPath: request.status === 'done' ? null : request.importedPath,
      libraryItemId: null,
      cleanupPending: false,
      blocklist: [...new Set(blocklist)]
    })
    this.emitUpdate(request)
    return request
  }

  /**
   * Retry a failed step: download still on the seedbox -> resume polling; files in staging -> import again
   *
   * @param {import('../models/AudiobookRequest')} request
   */
  async retry(request) {
    if (request.status !== 'failed') throw new Error('Only failed requests can be retried')
    if (!request.torrentHash) throw new Error('Nothing was grabbed - search for a release instead')
    await this.setStatus(request, request.torrentName ? 'syncing' : 'grabbed', 'Retrying')
    this.startPolling()
    setTimeout(() => this.poll(), 500)
    return request
  }
}

module.exports = new AudiobookFetchManager()
module.exports.guessEditionType = guessEditionType
module.exports.parseReleaseName = parseReleaseName
module.exports.detectLanguage = detectLanguage
