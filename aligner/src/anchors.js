import { readdir, readFile } from 'node:fs/promises'
import { join, posix, sep } from 'node:path'

import { parseXml, readSpine } from './epub.js'
import { TextIndex } from './textIndex.js'

export const MAP_VERSION = 1

/**
 * @typedef Anchor
 * @property {number|null} t audio start, seconds from the start of the first track; null if not narrated
 * @property {number|null} e audio end
 * @property {string} c epub.js CFI of the sentence start
 * @property {[number, number]} k reading order: [node number from `nodes`, character offset]
 *
 * @typedef ReadAlongMap
 * @property {number} version
 * @property {string} alignerVersion
 * @property {string} createdAt
 * @property {number} duration total audio seconds
 * @property {number} coverage share of ebook sentences the aligner matched to the audio
 * @property {{ sentences: number, narrated: number, matched: number, unresolved: number }} stats
 * @property {Anchor[]} anchors reading order
 * @property {Record<string, number>} nodes epub.js path of every text node in the book -> its number in reading order
 */

/**
 * Turns the aligner's media overlays (one SMIL <par> per sentence: a text
 * fragment plus an audio clip) into anchors Bookfire can search:
 * global audio time <-> CFI.
 *
 * @param {object} input
 * @param {string} input.overlaysDir the aligned EPUB's .smil files, extracted with their zip paths
 * @param {string} input.reportPath report written by `align --reports`
 * @param {string} input.epubPath the original EPUB (never modified)
 * @param {string[]} input.trackPaths audio files given to the aligner, in playback order
 * @param {number[]} input.durations seconds, same order as trackPaths
 * @param {string} input.alignerVersion
 * @returns {Promise<ReadAlongMap>}
 */
export async function buildMap({ overlaysDir, reportPath, epubPath, trackPaths, durations, alignerVersion }) {
  const report = JSON.parse(await readFile(reportPath, 'utf8'))
  const trackOffset = buildTrackOffsets(report, trackPaths, durations)
  const pars = await readOverlays(overlaysDir)

  // Every chapter gets a text index, aligned or not, so any reading position in the book can be placed
  const spine = await readSpine(epubPath)
  const spineByHref = new Map(spine.map((item) => [item.href, item]))
  /** @type {Map<number, { index: TextIndex, cursor: number, firstNode: number }>} */
  const indexes = new Map()
  /** @type {Record<string, number>} */
  const nodes = {}
  let nodeCount = 0
  for (const item of spine) {
    let index
    try {
      index = new TextIndex(item.getDocument(), item.cfiBase)
    } catch {
      continue // not XHTML (e.g. an SVG cover page)
    }
    indexes.set(item.index, { index, cursor: 0, firstNode: nodeCount })
    for (const path of index.nodePaths()) nodes[path] = nodeCount++
  }

  /** @type {Anchor[]} */
  const anchors = []
  let unresolved = 0
  let matched = 0
  for (const par of pars) {
    // Audio with no text of its own (publisher intro, music); it borrows the next sentence's text ref
    if (par.type === 'storyteller:audio-only') continue
    const [href, fragment = ''] = par.textSrc.split('#')
    const item = spineByHref.get(href)
    if (!item) {
      unresolved++
      continue
    }
    const entry = indexes.get(item.index)
    if (!entry) {
      unresolved++
      continue
    }
    const position = entry.index.find(fragment, entry.cursor)
    if (position === -1) {
      unresolved++
      continue
    }
    entry.cursor = position + 1

    let t = null
    let e = null
    const offset = par.audioSrc ? trackOffset.get(posix.basename(par.audioSrc)) : undefined
    if (offset !== undefined && par.clipBegin !== null) {
      t = round(offset + par.clipBegin)
      e = round(offset + (par.clipEnd ?? par.clipBegin))
    }
    if (par.type === 'storyteller:matched') matched++
    const at = entry.index.locate(position)
    anchors.push({ t, e, c: entry.index.cfiAt(position), k: [entry.firstNode + at.node, at.offset] })
  }

  anchors.sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1])
  const narrated = anchors.filter((a) => a.t !== null).length
  return {
    version: MAP_VERSION,
    alignerVersion,
    createdAt: new Date().toISOString(),
    duration: round(durations.reduce((sum, d) => sum + d, 0)),
    coverage: anchors.length ? round(matched / anchors.length, 4) : 0,
    stats: { sentences: anchors.length, narrated, matched, unresolved },
    anchors,
    nodes
  }
}

/**
 * The aligner splits the input into tracks (by chapter). Each report track says
 * which input file it came from and where; this maps the track's file name to
 * its start in seconds from the beginning of the whole book.
 *
 * @param {any} report
 * @param {string[]} trackPaths
 * @param {number[]} durations
 * @returns {Map<string, number>}
 */
function buildTrackOffsets(report, trackPaths, durations) {
  const inputOffset = new Map()
  let sum = 0
  trackPaths.forEach((path, i) => {
    inputOffset.set(posix.basename(path), sum)
    sum += durations[i]
  })

  const offsets = new Map()
  for (const track of report.tracks ?? []) {
    const name = posix.basename(track.name)
    if (track.source?.file) {
      const base = inputOffset.get(posix.basename(track.source.file))
      if (base === undefined) throw new Error(`Report track ${name} comes from unknown file ${track.source.file}`)
      offsets.set(name, base + track.source.start)
    } else {
      // Not split from a larger file: it is one of the inputs
      const base = inputOffset.get(name)
      if (base === undefined) throw new Error(`Report track ${name} has no source`)
      offsets.set(name, base)
    }
  }
  return offsets
}

/**
 * @typedef Par
 * @property {string} textSrc zip path + text fragment, e.g. OEBPS/xhtml/c1.xhtml#:~:text=a,b
 * @property {string|null} type storyteller:matched, :interpolated, :unmatched, :dropped or :audio-only
 * @property {string|null} audioSrc zip path of the clip's track
 * @property {number|null} clipBegin seconds into the track
 * @property {number|null} clipEnd
 *
 * @param {string} dir
 * @returns {Promise<Par[]>} document order within each overlay
 */
async function readOverlays(dir) {
  const files = (await readdir(dir, { recursive: true })).filter((f) => f.toLowerCase().endsWith('.smil')).sort()
  const pars = []
  for (const file of files) {
    const zipPath = file.split(sep).join('/')
    const doc = parseXml(await readFile(join(dir, file), 'utf8'))
    const resolve = (src) => posix.normalize(posix.join(posix.dirname(zipPath), decodeURI(src)))
    for (const par of doc.getElementsByTagNameNS('*', 'par')) {
      const text = par.getElementsByTagNameNS('*', 'text')[0]
      const audio = par.getElementsByTagNameNS('*', 'audio')[0]
      const textSrc = text?.getAttribute('src')
      if (!textSrc) continue
      const [textHref, fragment = ''] = textSrc.split('#')
      pars.push({
        textSrc: `${resolve(textHref)}#${fragment}`,
        type: par.getAttribute('epub:type'),
        audioSrc: audio ? resolve(audio.getAttribute('src').split('#')[0]) : null,
        clipBegin: audio ? parseClock(audio.getAttribute('clipBegin')) : null,
        clipEnd: audio ? parseClock(audio.getAttribute('clipEnd')) : null
      })
    }
  }
  return pars
}

/**
 * SMIL clock values: "12.5s", "250ms", "1.5min", "1h", "01:02:03.5", "02:03.5"
 * @param {string|null} value
 * @returns {number|null} seconds
 */
export function parseClock(value) {
  if (!value) return null
  const v = value.trim()
  const timecount = /^([\d.]+)(h|min|s|ms)?$/.exec(v)
  if (timecount) {
    const n = Number(timecount[1])
    return { h: n * 3600, min: n * 60, ms: n / 1000 }[timecount[2]] ?? n
  }
  const parts = v.split(':').map(Number)
  if (parts.some(Number.isNaN)) return null
  return parts.reduce((total, part) => total * 60 + part, 0)
}

function round(n, digits = 3) {
  const f = 10 ** digits
  return Math.round(n * f) / f
}
