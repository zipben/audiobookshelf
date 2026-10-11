import { readFile } from 'node:fs/promises'
import { posix } from 'node:path'

import { strFromU8, unzipSync } from 'fflate'
import { JSDOM } from 'jsdom'

/**
 * @typedef SpineItem
 * @property {number} index position in the spine
 * @property {string} href zip path, e.g. OEBPS/xhtml/014_c001_Chapter_1.xhtml
 * @property {string} cfiBase what epub.js uses as the section's cfiBase, e.g. /6/22
 * @property {() => Document} getDocument parses the XHTML on first use
 */

/**
 * Reads an EPUB's spine the way epub.js does, so CFIs built against these
 * documents match the ones Bookfire's reader produces.
 *
 * @param {string} epubPath
 * @returns {Promise<SpineItem[]>}
 */
export async function readSpine(epubPath) {
  // Images and fonts are skipped; only the package, container and text are needed
  const files = unzipSync(await readFile(epubPath), {
    filter: (file) => /\.(x?html?|opf|xml)$/i.test(file.name)
  })
  const text = (name) => {
    const data = files[name]
    if (!data) throw new Error(`EPUB is missing ${name}`)
    return strFromU8(data)
  }

  const container = parseXml(text('META-INF/container.xml'))
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path')
  if (!opfPath) throw new Error('EPUB container.xml has no rootfile')
  const opfDir = posix.dirname(opfPath)

  const opf = parseXml(text(opfPath))
  const manifest = new Map()
  for (const item of opf.querySelectorAll('manifest > item')) {
    const href = decodeURIComponent(item.getAttribute('href') || '')
    manifest.set(item.getAttribute('id'), posix.normalize(posix.join(opfDir, href)))
  }

  const spineEl = opf.querySelector('spine')
  if (!spineEl) throw new Error('EPUB package has no spine')
  // epub.js: indexOfElementNode(spineNode), then generateChapterComponent()
  const spineNodeIndex = Array.from(spineEl.parentNode.children).indexOf(spineEl)

  return Array.from(spineEl.querySelectorAll('itemref')).map((itemref, index) => {
    const href = manifest.get(itemref.getAttribute('idref'))
    const id = itemref.getAttribute('id')
    let doc = null
    return {
      index,
      href,
      cfiBase: `/${(spineNodeIndex + 1) * 2}/${(index + 1) * 2}${id ? `[${id}]` : ''}`,
      getDocument() {
        if (!doc) doc = parseXml(text(href), 'application/xhtml+xml')
        return doc
      }
    }
  })
}

/**
 * @param {string} source
 * @param {string} [contentType]
 * @returns {Document}
 */
export function parseXml(source, contentType = 'application/xml') {
  return new JSDOM(source, { contentType }).window.document
}
