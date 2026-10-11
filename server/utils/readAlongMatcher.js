const { levenshteinSimilarity } = require('./index')

/**
 * Finds the EPUB that most likely is the same book as each audiobook, for the
 * admin read-along matching page.
 *
 * Comparing every audiobook with every EPUB is tens of millions of pairs, so
 * EPUBs are indexed by author surname (and by title for books with no usable
 * author) and only those are compared.
 */

// Title similarity needed when both authors match / when there is no author to check
const MIN_TITLE_SCORE = 0.85
const MIN_TITLE_SCORE_NO_AUTHOR = 0.97
const MIN_AUTHOR_SCORE = 0.8
// Without an author to check, a short title like "Siege" or "Exodus" is too common to trust
const MIN_WORDS_NO_AUTHOR = 3
const MAX_MATCHES = 3
// Narrators, publishers and placeholders that show up in the author field
const NOT_AUTHORS = new Set(['unknown', 'various', 'various authors', 'anonymous', 'graphicaudio', 'graphic audio', 'full cast'])

/**
 * @typedef MatchInput
 * @property {string} id
 * @property {string} title
 * @property {string} authorNames comma separated, first last
 * @property {boolean} hasAudio
 * @property {boolean} hasEpub
 *
 * @typedef Match
 * @property {string} id ebook library item id
 * @property {number} score 0-1
 * @property {number} titleScore
 * @property {number|null} authorScore null when either side has no usable author
 *
 * @typedef Candidate
 * @property {string} id audiobook library item id
 * @property {Match[]} matches best first
 */

/**
 * @param {string} value
 * @returns {string} lower case ascii words separated by single spaces
 */
function normalize(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Ways of writing a title worth comparing: the whole title and the part before a subtitle,
 * without bracketed extras like "(Unabridged)" or "[01]" and without a leading article
 *
 * @param {string} title
 * @returns {string[]}
 */
function titleVariants(title) {
  const cleaned = String(title || '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(un)?abridged\b/gi, ' ')
  const variants = [cleaned, cleaned.split(/[:;]| - /)[0]].map((t) => normalize(t).replace(/^(the|a|an) /, ''))
  return [...new Set(variants.filter(Boolean))]
}

/**
 * Numbers in brackets, e.g. "[03-01]" or "(2 of 2)", which mark parts of a split book
 *
 * @param {string} title
 * @returns {string}
 */
function partNumbers(title) {
  const brackets = String(title || '').match(/\([^)]*\)|\[[^\]]*\]/g) || []
  return brackets.flatMap((b) => (b.match(/\d+/g) || []).map(Number)).join(' ')
}

/**
 * @param {string} authorNames
 * @returns {string[]} normalized surnames
 */
function surnames(authorNames) {
  return String(authorNames || '')
    .split(/,|;| and | & /)
    .map((name) => normalize(name))
    .filter((name) => name && !NOT_AUTHORS.has(name))
    .map((name) => name.split(' ').pop())
    .filter((name) => name.length > 1)
}

/**
 * @param {string[]} a
 * @param {string[]} b
 */
function bestSimilarity(a, b) {
  let best = 0
  for (const x of a) {
    for (const y of b) best = Math.max(best, x === y ? 1 : levenshteinSimilarity(x, y))
  }
  return best
}

/**
 * @param {MatchInput[]} items every book item
 * @param {(id: string) => boolean} isLinked items already in a read-along link
 * @returns {Candidate[]} unlinked audiobooks with at least one good EPUB match, best scores first
 */
function findReadAlongMatches(items, isLinked) {
  const prepare = (item) => ({ item, titles: titleVariants(item.title), surnames: surnames(item.authorNames), parts: partNumbers(item.title) })
  const ebooks = items.filter((item) => item.hasEpub && !isLinked(item.id)).map(prepare)

  /** @type {Map<string, object[]>} */
  const bySurname = new Map()
  /** @type {Map<string, object[]>} */
  const byTitle = new Map()
  const addTo = (index, key, value) => {
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(value)
  }
  for (const ebook of ebooks) {
    ebook.surnames.forEach((name) => addTo(bySurname, name, ebook))
    ebook.titles.forEach((title) => addTo(byTitle, title, ebook))
  }

  const candidates = []
  for (const item of items) {
    if (!item.hasAudio || isLinked(item.id)) continue
    const audio = prepare(item)
    if (!audio.titles.length) continue

    // Same surname, or exactly the same title when an author is missing or a misspelled surname
    const pool = new Set()
    audio.surnames.forEach((name) => (bySurname.get(name) || []).forEach((e) => pool.add(e)))
    audio.titles.forEach((title) => (byTitle.get(title) || []).forEach((e) => pool.add(e)))

    /** @type {Match[]} */
    const matches = []
    if (item.hasEpub) matches.push({ id: item.id, score: 1, titleScore: 1, authorScore: 1 })
    for (const ebook of pool) {
      if (ebook.item.id === item.id) continue
      if (audio.parts && ebook.parts && audio.parts !== ebook.parts) continue
      const titleScore = bestSimilarity(audio.titles, ebook.titles)
      const hasAuthors = audio.surnames.length && ebook.surnames.length
      const authorScore = hasAuthors ? bestSimilarity(audio.surnames, ebook.surnames) : null
      if (authorScore === null) {
        if (titleScore < MIN_TITLE_SCORE_NO_AUTHOR || audio.titles[0].split(' ').length < MIN_WORDS_NO_AUTHOR) continue
      } else if (titleScore < MIN_TITLE_SCORE || authorScore < MIN_AUTHOR_SCORE) continue
      const score = authorScore === null ? titleScore * 0.9 : titleScore * 0.8 + authorScore * 0.2
      matches.push({ id: ebook.item.id, score: Math.round(score * 1000) / 1000, titleScore, authorScore })
    }
    if (!matches.length) continue
    matches.sort((a, b) => b.score - a.score)
    candidates.push({ id: item.id, matches: matches.slice(0, MAX_MATCHES) })
  }
  return candidates.sort((a, b) => b.matches[0].score - a.matches[0].score)
}

module.exports = { findReadAlongMatches, titleVariants, surnames, partNumbers }
