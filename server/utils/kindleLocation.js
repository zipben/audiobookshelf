const Path = require('path')
const { LRUCache } = require('lru-cache')
const { parseDocument } = require('htmlparser2')
const fs = require('../libs/fsExtra')
const StreamZip = require('../libs/nodeStreamZip')

/**
 * Kindle numbers a book in "locations" of 150 bytes of its HTML. An EPUB's chapter files are close
 * to what Kindle stores after conversion, so counting their body bytes up to the reading position
 * gives a location that is near the Kindle edition's (front matter can shift it a little).
 */
const BYTES_PER_LOCATION = 150

/** @type {LRUCache<string, { chapters: { href: string, cfiBase: string, bytes: number, bytesBefore: number }[], totalBytes: number }>} */
const layoutCache = new LRUCache({ max: 20 })

const isElement = (node) => node.type === 'tag' || node.type === 'script' || node.type === 'style'

/**
 * @param {StreamZip.StreamZipAsync} zip
 * @param {string} entry
 */
async function readEntry(zip, entry) {
  return (await zip.entryData(entry)).toString('utf8')
}

/**
 * @param {string} xml
 * @param {string} tagName local name, namespace prefix ignored
 */
function findAll(xml, tagName) {
  const found = []
  const walk = (node) => {
    for (const child of node.children || []) {
      if (!isElement(child)) continue
      if (child.name.split(':').pop().toLowerCase() === tagName) found.push(child)
      walk(child)
    }
  }
  walk(parseDocument(xml, { xmlMode: true }))
  return found
}

/**
 * Spine documents in reading order, every itemref included so indexes match CFI spine steps
 *
 * @param {StreamZip.StreamZipAsync} zip
 * @returns {Promise<{ href: string, cfiBase: string }[]>} href is the zip entry, null if not in the manifest;
 *   cfiBase is the package part of a CFI as epub.js writes it, e.g. "/6/4[chap01]"
 */
async function readSpine(zip) {
  const container = await readEntry(zip, 'META-INF/container.xml')
  const opfPath = findAll(container, 'rootfile')[0]?.attribs['full-path']
  if (!opfPath) throw new Error('No package document')
  const opf = await readEntry(zip, opfPath)
  const opfDir = Path.posix.dirname(opfPath)
  const manifest = new Map(findAll(opf, 'item').map((item) => [item.attribs.id, item.attribs.href]))
  const spineNode = findAll(opf, 'spine')[0]
  const spineNodeIndex = spineNode ? spineNode.parent.children.filter(isElement).indexOf(spineNode) : 2
  return findAll(opf, 'itemref').map((itemref, index) => {
    const href = manifest.get(itemref.attribs.idref)
    // epub.js asserts the itemref's own id, which most books leave out
    const idAssertion = itemref.attribs.id ? `[${itemref.attribs.id}]` : ''
    return {
      href: href ? Path.posix.normalize(Path.posix.join(opfDir, decodeURIComponent(href))) : null,
      cfiBase: `/${(spineNodeIndex + 1) * 2}/${(index + 1) * 2}${idAssertion}`
    }
  })
}

/**
 * @param {string} xhtml
 * @returns {{ doc: any, body: any }}
 */
function parseChapter(xhtml) {
  const doc = parseDocument(xhtml, { xmlMode: true, withStartIndices: true, withEndIndices: true })
  const body = findIn(doc, (node) => isElement(node) && node.name.split(':').pop().toLowerCase() === 'body')
  return { doc, body }
}

function findIn(node, test) {
  for (const child of node.children || []) {
    if (test(child)) return child
    const found = findIn(child, test)
    if (found) return found
  }
  return null
}

/**
 * Byte span of a chapter's <body> contents
 *
 * @param {string} xhtml
 * @param {any} body
 */
function bodyBytes(xhtml, body) {
  if (!body) return Buffer.byteLength(xhtml)
  return Buffer.byteLength(xhtml.slice(body.startIndex, body.endIndex + 1))
}

/**
 * @param {string} epubPath
 */
async function getLayout(epubPath) {
  const stat = await fs.stat(epubPath)
  const cacheKey = `${epubPath}:${stat.size}:${stat.mtimeMs}`
  const cached = layoutCache.get(cacheKey)
  if (cached) return cached

  const zip = new StreamZip.async({ file: epubPath })
  try {
    const spine = await readSpine(zip)
    const chapters = []
    let totalBytes = 0
    for (const { href, cfiBase } of spine) {
      let bytes = 0
      if (href && /\.(x?html?|xml)$/i.test(href)) {
        const xhtml = await readEntry(zip, href).catch(() => null)
        if (xhtml) bytes = bodyBytes(xhtml, parseChapter(xhtml).body)
      }
      chapters.push({ href, cfiBase, bytes, bytesBefore: totalBytes })
      totalBytes += bytes
    }
    const layout = { chapters, totalBytes }
    layoutCache.set(cacheKey, layout)
    return layout
  } finally {
    await zip.close().catch(() => {})
  }
}

/**
 * Splits an epub.js CFI into its spine index and the steps inside the chapter.
 * Range CFIs resolve to their start; id assertions are dropped.
 *
 * @param {string} cfi
 * @returns {{ spineIndex: number, steps: number[], offset: number } | null}
 */
function parseCfi(cfi) {
  const match = /^epubcfi\((.*)\)$/.exec(String(cfi || '').trim())
  if (!match) return null
  const parts = match[1].replace(/\[[^\]]*\]/g, '').split(',')
  const full = parts.length >= 3 ? parts[0] + parts[1] : parts[0]
  const offsetMatch = /:(\d+)$/.exec(full)
  const path = offsetMatch ? full.slice(0, offsetMatch.index) : full
  const [packagePath, chapterPath = ''] = path.split('!')
  const packageSteps = packagePath.split('/').filter(Boolean).map(Number)
  const steps = chapterPath.split('/').filter(Boolean).map(Number)
  if (packageSteps.length < 2 || [...packageSteps, ...steps].some((n) => !Number.isInteger(n))) return null
  return { spineIndex: packageSteps[1] / 2 - 1, steps, offset: offsetMatch ? Number(offsetMatch[1]) : 0 }
}

/**
 * Character index in the chapter source that a CFI points at, walking steps the way epub.js does:
 * even steps count element children, odd steps count text children only.
 *
 * @param {any} doc
 * @param {number[]} steps
 * @param {number} offset into the text node's decoded data
 * @param {string} [source] the parsed markup, to step over encoded entities exactly
 * @returns {number|null}
 */
function sourceIndexForSteps(doc, steps, offset, source) {
  let node = (doc.children || []).find(isElement)
  for (const step of steps) {
    const children = node?.children || []
    if (step % 2 === 0) {
      node = children.filter(isElement)[step / 2 - 1]
    } else {
      node = children.filter((child) => child.type === 'text')[(step - 1) / 2]
    }
    if (!node) return null
  }
  if (!node) return null
  if (node.type === 'text') {
    if (source == null) return node.startIndex + Math.min(offset, node.data.length)
    return node.startIndex + sourceLengthOfText(source.slice(node.startIndex, node.endIndex + 1), offset)
  }
  return node.startIndex
}

// One match per character of a text node's decoded data: an entity or a single source character
const SOURCE_CHAR = /&#?[a-zA-Z0-9]+;|[\s\S]/g

/**
 * Source characters spanned by the first `dataLength` decoded characters
 *
 * @param {string} source
 * @param {number} dataLength
 */
function sourceLengthOfText(source, dataLength) {
  let length = 0
  for (const match of source.matchAll(SOURCE_CHAR)) {
    if (dataLength-- <= 0) break
    length += match[0].length
  }
  return length
}

/**
 * Decoded characters in the first `sourceLength` source characters
 *
 * @param {string} source
 * @param {number} sourceLength
 */
function dataLengthOfSource(source, sourceLength) {
  let dataLength = 0
  for (const match of source.matchAll(SOURCE_CHAR)) {
    if (match.index + match[0].length > sourceLength) break
    dataLength++
  }
  return dataLength
}

/**
 * Estimates the Kindle location for an EPUB reading position
 *
 * @param {string} epubPath
 * @param {string} cfi epub.js CFI saved as ebookLocation
 * @param {number} [fallbackProgress] 0-1, used when the CFI cannot be placed
 * @returns {Promise<{ location: number, total: number } | null>}
 */
async function estimateKindleLocation(epubPath, cfi, fallbackProgress) {
  const layout = await getLayout(epubPath)
  if (!layout.totalBytes) return null
  const total = Math.floor(layout.totalBytes / BYTES_PER_LOCATION) + 1
  const toLocation = (bytes) => Math.min(Math.floor(bytes / BYTES_PER_LOCATION) + 1, total)

  const parsed = parseCfi(cfi)
  const chapter = parsed ? layout.chapters[parsed.spineIndex] : null
  if (!chapter) {
    if (fallbackProgress == null) return null
    return { location: toLocation(fallbackProgress * layout.totalBytes), total }
  }

  let bytesIntoChapter = 0
  if (chapter.bytes && parsed.steps.length) {
    const zip = new StreamZip.async({ file: epubPath })
    try {
      const xhtml = await readEntry(zip, chapter.href)
      const { doc, body } = parseChapter(xhtml)
      const index = sourceIndexForSteps(doc, parsed.steps, parsed.offset, xhtml)
      if (index !== null && body && index > body.startIndex) {
        bytesIntoChapter = Math.min(Buffer.byteLength(xhtml.slice(body.startIndex, index)), chapter.bytes)
      }
    } finally {
      await zip.close().catch(() => {})
    }
  }
  return { location: toLocation(chapter.bytesBefore + bytesIntoChapter), total }
}

/**
 * CFI steps from the root element down to a node, numbered the way sourceIndexForSteps reads them
 *
 * @param {any} node
 * @returns {number[]}
 */
function stepsForNode(node) {
  const steps = []
  while (node.parent && node.parent.type !== 'root') {
    const siblings = node.parent.children
    if (node.type === 'text') {
      steps.unshift(siblings.filter((child) => child.type === 'text').indexOf(node) * 2 + 1)
    } else {
      steps.unshift((siblings.filter(isElement).indexOf(node) + 1) * 2)
    }
    node = node.parent
  }
  return steps
}

/**
 * First text node with visible text that ends at or after a source index
 *
 * @param {any} body
 * @param {number} index
 */
function textNodeAtOrAfter(body, index) {
  return findIn(body, (node) => node.type === 'text' && node.endIndex >= index && node.data.trim().length > 0)
}

/**
 * CFI for a Kindle location, the inverse of estimateKindleLocation
 *
 * @param {string} epubPath
 * @param {number} location 1-based; clamped to the book
 * @returns {Promise<{ cfi: string, location: number, total: number } | null>}
 */
async function cfiForKindleLocation(epubPath, location) {
  const layout = await getLayout(epubPath)
  if (!layout.totalBytes) return null
  const total = Math.floor(layout.totalBytes / BYTES_PER_LOCATION) + 1
  location = Math.min(Math.max(Math.floor(location) || 1, 1), total)
  const targetBytes = Math.min((location - 1) * BYTES_PER_LOCATION, layout.totalBytes - 1)

  let chapterIndex = layout.chapters.findIndex((chapter) => chapter.bytes && targetBytes < chapter.bytesBefore + chapter.bytes)
  if (chapterIndex < 0) chapterIndex = layout.chapters.findLastIndex((chapter) => chapter.bytes)
  const chapter = layout.chapters[chapterIndex]

  const zip = new StreamZip.async({ file: epubPath })
  let xhtml
  try {
    xhtml = await readEntry(zip, chapter.href)
  } finally {
    await zip.close().catch(() => {})
  }

  const { body } = parseChapter(xhtml)
  const fallback = { cfi: `epubcfi(${chapter.cfiBase}!/4)`, location, total }
  if (!body) return fallback

  // Byte offset into the body -> character index in the source
  const bodySource = Buffer.from(xhtml.slice(body.startIndex))
  const index = body.startIndex + bodySource.subarray(0, targetBytes - chapter.bytesBefore).toString('utf8').length
  // Land on the visible text at or just after that point
  const node = textNodeAtOrAfter(body, index)
  if (!node) return fallback
  const offset = index > node.startIndex ? dataLengthOfSource(xhtml.slice(node.startIndex, node.endIndex + 1), index - node.startIndex) : 0
  return { cfi: `epubcfi(${chapter.cfiBase}!/${stepsForNode(node).join('/')}:${offset})`, location, total }
}

module.exports = { estimateKindleLocation, cfiForKindleLocation, parseCfi, sourceIndexForSteps, stepsForNode, BYTES_PER_LOCATION }
