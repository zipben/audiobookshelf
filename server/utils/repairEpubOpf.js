const crypto = require('crypto')

const DC_NAMESPACE = 'http://purl.org/dc/elements/1.1/'
// Loose BCP-47 shape check. Amazon rejects the package outright on a malformed tag.
const LANGUAGE_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

/**
 * Escape a string for use as XML text content
 * @param {string} value
 * @returns {string}
 */
function escapeXmlText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Read an attribute off a raw start tag, e.g. getAttr('<package a="1">', 'a') -> '1'
 * @param {string} tag
 * @param {string} name
 * @returns {string|null}
 */
function getAttr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))
  if (!match) return null
  return match[2] !== undefined ? match[2] : match[3]
}

/**
 * Set (or add) an attribute on a raw start tag
 * @param {string} tag
 * @param {string} name
 * @param {string} value
 * @returns {string}
 */
function setAttr(tag, name, value) {
  const existing = new RegExp(`(\\s${name}\\s*=\\s*)("[^"]*"|'[^']*')`, 'i')
  if (existing.test(tag)) {
    return tag.replace(existing, `$1"${value}"`)
  }
  const selfClosing = /\/>$/.test(tag)
  return tag.replace(/\s*\/?>$/, ` ${name}="${value}"${selfClosing ? ' />' : '>'}`)
}

/**
 * Find the prefix bound to the Dublin Core namespace, e.g. "dc:".
 * Returns null when the namespace is not declared anywhere in the document.
 * @param {string} xml
 * @returns {string|null}
 */
function findDcPrefix(xml) {
  const match = xml.match(new RegExp(`xmlns:([A-Za-z0-9_.-]+)\\s*=\\s*["']${DC_NAMESPACE}["']`, 'i'))
  return match ? `${match[1]}:` : null
}

/**
 * Match a Dublin Core element inside the metadata block.
 * @param {string} block
 * @param {string} prefix
 * @param {string} name
 * @returns {{ full: string, attrs: string, text: string }|null}
 */
function matchDcElement(block, prefix, name) {
  const paired = new RegExp(`<${prefix}${name}((?:\\s[^>]*)?)>([\\s\\S]*?)</${prefix}${name}\\s*>`, 'i')
  const found = block.match(paired)
  if (found) return { full: found[0], attrs: found[1] || '', text: found[2] || '' }
  const empty = new RegExp(`<${prefix}${name}((?:\\s[^>]*)?)/>`, 'i')
  const foundEmpty = block.match(empty)
  if (foundEmpty) return { full: foundEmpty[0], attrs: foundEmpty[1] || '', text: '' }
  return null
}

/**
 * Repair the OPF metadata that Amazon's Send to Kindle pipeline rejects on.
 *
 * Deliberately does targeted edits rather than a parse/rebuild round-trip: a
 * full rewrite reorders elements and drops comments and CDATA, which risks
 * breaking books that are currently valid. Books with no defects come back
 * byte-identical.
 *
 * Handles: missing/unresolved/empty unique-identifier, missing dc:identifier,
 * missing or malformed dc:language, and empty dc:title.
 *
 * @param {string} xml - raw content.opf
 * @param {{ title?: string, language?: string }} fallbacks - values from the Audiobookshelf record
 * @returns {{ xml: string, changes: string[] }}
 */
function repairOpfXml(xml, fallbacks = {}) {
  const changes = []
  if (typeof xml !== 'string' || !xml.length) return { xml, changes }

  let out = xml
  if (out.charCodeAt(0) === 0xfeff) {
    out = out.slice(1)
    changes.push('removed UTF-8 BOM')
  }

  const pkgMatch = out.match(/<package\b[^>]*>/i)
  const metaOpenMatch = out.match(/<([A-Za-z0-9_.-]+:)?metadata\b[^>]*>/i)
  const metaPrefix = metaOpenMatch ? metaOpenMatch[1] || '' : ''
  const metaCloseMatch = out.match(new RegExp(`</${metaPrefix}metadata\\s*>`, 'i'))
  // Without a package tag and a metadata block there is nothing safe to edit.
  if (!pkgMatch || !metaOpenMatch || !metaCloseMatch) return { xml, changes: [] }

  let pkgTag = pkgMatch[0]
  const metaStart = metaOpenMatch.index + metaOpenMatch[0].length
  const metaEnd = out.indexOf(metaCloseMatch[0], metaStart)
  let block = out.slice(metaStart, metaEnd)

  // Ensure a dc: prefix exists before we emit any Dublin Core elements
  let dcPrefix = findDcPrefix(out)
  let declareDc = false
  if (!dcPrefix) {
    dcPrefix = 'dc:'
    declareDc = true
  }

  const inserts = []

  // --- dc:title -------------------------------------------------------------
  const titleEl = matchDcElement(block, dcPrefix, 'title')
  if ((!titleEl || !titleEl.text.trim()) && fallbacks.title) {
    if (titleEl) block = block.replace(titleEl.full, '')
    inserts.push(`<${dcPrefix}title>${escapeXmlText(fallbacks.title)}</${dcPrefix}title>`)
    changes.push(`set dc:title to "${fallbacks.title}"`)
  }

  // --- dc:language ----------------------------------------------------------
  const langEl = matchDcElement(block, dcPrefix, 'language')
  const langValue = langEl ? langEl.text.trim() : ''
  if (!langValue || !LANGUAGE_RE.test(langValue)) {
    const fallbackLang = LANGUAGE_RE.test(fallbacks.language || '') ? fallbacks.language : 'en'
    if (langEl) block = block.replace(langEl.full, '')
    inserts.push(`<${dcPrefix}language>${escapeXmlText(fallbackLang)}</${dcPrefix}language>`)
    changes.push(langValue ? `replaced malformed dc:language "${langValue}" with "${fallbackLang}"` : `set missing dc:language to "${fallbackLang}"`)
  }

  // --- dc:identifier / package unique-identifier -----------------------------
  const identifiers = []
  const idRe = new RegExp(`<${dcPrefix}identifier((?:\\s[^>]*)?)>([\\s\\S]*?)</${dcPrefix}identifier\\s*>`, 'gi')
  let idMatch
  while ((idMatch = idRe.exec(block)) !== null) {
    identifiers.push({ full: idMatch[0], attrs: idMatch[1] || '', text: idMatch[2] || '' })
  }

  const uniqueId = getAttr(pkgTag, 'unique-identifier')
  const resolves = uniqueId && identifiers.some((i) => getAttr(`<i${i.attrs}>`, 'id') === uniqueId && i.text.trim())

  if (!resolves) {
    const usable = identifiers.find((i) => i.text.trim())
    if (usable) {
      let usableId = getAttr(`<i${usable.attrs}>`, 'id')
      if (!usableId) {
        usableId = 'abs-book-id'
        const repaired = usable.full.replace(new RegExp(`^<${dcPrefix}identifier`, 'i'), `<${dcPrefix}identifier id="${usableId}"`)
        block = block.replace(usable.full, repaired)
        changes.push('added missing id attribute to dc:identifier')
      }
      pkgTag = setAttr(pkgTag, 'unique-identifier', usableId)
      changes.push(`pointed unique-identifier at existing dc:identifier "${usableId}"`)
    } else {
      const generatedId = 'abs-book-id'
      inserts.push(`<${dcPrefix}identifier id="${generatedId}">urn:uuid:${crypto.randomUUID()}</${dcPrefix}identifier>`)
      pkgTag = setAttr(pkgTag, 'unique-identifier', generatedId)
      changes.push('generated a dc:identifier and wired unique-identifier to it')
    }
  }

  if (!changes.length) return { xml, changes: [] }

  if (inserts.length) block = `\n    ${inserts.join('\n    ')}${block}`

  if (declareDc) {
    pkgTag = setAttr(pkgTag, 'xmlns:dc', DC_NAMESPACE)
    changes.push('declared the Dublin Core namespace')
  }

  out = out.slice(0, metaStart) + block + out.slice(metaEnd)
  out = out.replace(pkgMatch[0], pkgTag)
  return { xml: out, changes }
}

module.exports.repairOpfXml = repairOpfXml
module.exports.MAX_KINDLE_ATTACHMENT_BYTES = 50 * 1024 * 1024
