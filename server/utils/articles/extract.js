const { JSDOM, VirtualConsole } = require('jsdom')
const { Readability } = require('@mozilla/readability')

// Elements kept in the EPUB chapter; anything else is unwrapped (children kept) or dropped
const KEEP_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li', 'a', 'em', 'strong', 'b', 'i', 'u', 's', 'sub', 'sup', 'br', 'hr', 'img', 'figure', 'figcaption', 'pre', 'code', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'dl', 'dt', 'dd', 'abbr', 'cite', 'q', 'small', 'mark', 'del', 'ins', 'aside', 'section'])
const DROP_TAGS = new Set(['script', 'style', 'noscript', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'svg', 'math', 'video', 'audio', 'source', 'picture', 'template', 'nav', 'footer', 'header'])
const KEEP_ATTRS = { a: ['href'], img: ['src', 'alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], ol: ['start'] }

function makeDom(input, url, contentType) {
  const virtualConsole = new VirtualConsole() // swallow page CSS/JS errors
  // Always parse as HTML; pass the header charset through so jsdom decodes Buffers correctly (it sniffs <meta charset> otherwise)
  const charset = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1]
  return new JSDOM(input, { url, contentType: charset ? `text/html; charset=${charset}` : 'text/html', virtualConsole })
}

function metaContent(doc, ...names) {
  for (const name of names) {
    const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"], meta[itemprop="${name}"]`)
    const value = el?.getAttribute('content')?.trim()
    if (value) return value
  }
  return null
}

function readJsonLd(doc) {
  const out = {}
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let data
    try {
      data = JSON.parse(script.textContent)
    } catch {
      continue
    }
    const nodes = [].concat(data?.['@graph'] || data || [])
    for (const node of nodes) {
      const type = [].concat(node?.['@type'] || []).join(' ')
      if (!/Article|BlogPosting|NewsArticle|Report|Posting/i.test(type)) continue
      const author = [].concat(node.author || [])[0]
      out.author ||= typeof author === 'string' ? author : author?.name
      out.datePublished ||= node.datePublished
      out.publisher ||= typeof node.publisher === 'string' ? node.publisher : node.publisher?.name
      const image = [].concat(node.image || [])[0]
      out.image ||= typeof image === 'string' ? image : image?.url
    }
  }
  return out
}

function cleanByline(byline) {
  if (!byline || typeof byline !== 'string') return null
  let b = byline.replace(/\s+/g, ' ').trim()
  b = b.replace(/^(written\s+)?by[:\s]+/i, '').replace(/\s*[|•·].*$/, '').trim()
  if (!b || b.length > 80 || /https?:\/\//i.test(b)) return null
  return b
}

function absoluteUrl(src, base) {
  try {
    const url = new URL(src, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

/**
 * Copy a Readability result into a fresh XHTML-safe fragment: whitelisted tags and attributes only,
 * absolute links, lazy-load image sources resolved.
 *
 * @returns {{html:string, images:string[]}}
 */
function cleanContent(contentHtml, baseUrl) {
  const dom = new JSDOM(`<!DOCTYPE html><body></body>`, { url: baseUrl })
  const doc = dom.window.document
  const src = doc.createElement('div')
  src.innerHTML = contentHtml
  const out = doc.createElement('div')
  const images = []

  const walk = (node, parent) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3) {
        parent.appendChild(doc.createTextNode(child.textContent))
        continue
      }
      if (child.nodeType !== 1) continue
      const tag = child.tagName.toLowerCase()
      if (DROP_TAGS.has(tag)) continue
      if (!KEEP_TAGS.has(tag)) {
        walk(child, parent) // unwrap div/span/article/etc.
        continue
      }
      if (tag === 'img') {
        const raw = child.getAttribute('data-src') || child.getAttribute('data-lazy-src') || child.getAttribute('data-original') || child.getAttribute('src') || (child.getAttribute('srcset') || '').split(',').pop().trim().split(/\s+/)[0]
        const url = raw && !raw.startsWith('data:') ? absoluteUrl(raw, baseUrl) : null
        if (!url) continue
        const img = doc.createElement('img')
        img.setAttribute('src', url)
        img.setAttribute('alt', child.getAttribute('alt') || '')
        images.push(url)
        parent.appendChild(img)
        continue
      }
      const el = doc.createElement(tag)
      for (const attr of KEEP_ATTRS[tag] || []) {
        let value = child.getAttribute(attr)
        if (value == null) continue
        if (attr === 'href') {
          value = absoluteUrl(value, baseUrl)
          if (!value) continue
        }
        el.setAttribute(attr, value)
      }
      walk(child, el)
      // Drop empty inline/paragraph wrappers left behind by removed embeds
      if (!['br', 'hr', 'td', 'th'].includes(tag) && !el.textContent.trim() && !el.querySelector('img')) continue
      parent.appendChild(el)
    }
  }
  walk(src, out)
  return { html: out.innerHTML, images }
}

function paragraphTextLength(el) {
  let n = 0
  for (const p of el.querySelectorAll('p')) n += p.textContent.replace(/\s+/g, ' ').trim().length
  return n
}

/**
 * Some sites (Ars Technica, NYT, ...) split the article body into several same-class blocks with ads,
 * galleries and rails between them. Readability keeps one container, so find the largest group of
 * same-class blocks (2+) that hold paragraph text and return their HTML in document order.
 *
 * @param {Document} doc
 * @returns {{html:string, textLength:number}|null}
 */
function findSplitBody(doc) {
  const groups = new Map()
  for (const el of doc.querySelectorAll('div[class], section[class]')) {
    if (!el.querySelector('p')) continue
    const key = `${el.tagName}.${[...el.classList].sort().join('.')}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(el)
  }
  let best = null
  for (const els of groups.values()) {
    if (els.length < 2) continue
    // Ignore groups where one block contains another (generic wrapper classes)
    if (els.some((a) => els.some((b) => a !== b && a.contains(b)))) continue
    const withText = els.filter((el) => paragraphTextLength(el) >= 100)
    if (withText.length < 2) continue
    const textLength = withText.reduce((n, el) => n + paragraphTextLength(el), 0)
    if (!best || textLength > best.textLength) best = { els: withText, textLength }
  }
  if (!best) return null
  return { html: best.els.map((el) => el.outerHTML).join('\n'), textLength: best.textLength }
}

/**
 * Extract the readable article from an HTML page.
 *
 * @param {Buffer|string} input page HTML
 * @param {string} url final page URL (for resolving links)
 * @param {string} [contentType]
 * @returns {{title:string, byline:string|null, siteName:string|null, publishedTime:string|null, excerpt:string|null, language:string|null, leadImage:string|null, contentHtml:string, images:string[], textLength:number}|null}
 */
function extractArticle(input, url, contentType) {
  const dom = makeDom(input, url, contentType)
  const doc = dom.window.document
  const ld = readJsonLd(doc)
  const meta = {
    title: metaContent(doc, 'og:title', 'twitter:title'),
    siteName: metaContent(doc, 'og:site_name', 'application-name') || ld.publisher,
    author: metaContent(doc, 'author', 'article:author', 'parsely-author', 'sailthru.author', 'byl') || ld.author,
    published: metaContent(doc, 'article:published_time', 'datePublished', 'pubdate', 'date', 'DC.date.issued', 'parsely-pub-date') || ld.datePublished || doc.querySelector('time[datetime]')?.getAttribute('datetime'),
    image: metaContent(doc, 'og:image', 'og:image:url', 'twitter:image') || ld.image,
    language: doc.documentElement.getAttribute('lang')
  }

  const splitBody = findSplitBody(doc)
  const pageTitle = doc.title

  let article = new Readability(doc, { charThreshold: 300 }).parse()
  dom.window.close()

  // Readability kept one block of a split body: re-run on just the joined blocks
  const articleTextLength = article?.textContent ? article.textContent.replace(/\s+/g, ' ').trim().length : 0
  if (splitBody && splitBody.textLength > articleTextLength * 1.3) {
    const joined = new JSDOM(`<!DOCTYPE html><html><head><title></title></head><body><article>${splitBody.html}</article></body></html>`, { url, virtualConsole: new VirtualConsole() })
    joined.window.document.title = pageTitle
    const merged = new Readability(joined.window.document, { charThreshold: 300 }).parse()
    joined.window.close()
    if (merged?.content && merged.textContent.length > articleTextLength) {
      article = { ...merged, title: article?.title || merged.title, byline: article?.byline || merged.byline, siteName: article?.siteName || merged.siteName, publishedTime: article?.publishedTime || merged.publishedTime, excerpt: article?.excerpt || merged.excerpt, lang: article?.lang || merged.lang }
    }
  }
  if (!article?.content) return null

  const { html, images } = cleanContent(article.content, url)
  const host = new URL(url).hostname.replace(/^www\./, '')
  return {
    title: (article.title || meta.title || host).replace(/\s+/g, ' ').trim(),
    byline: cleanByline(article.byline) || cleanByline(meta.author),
    siteName: (article.siteName || meta.siteName || host).replace(/\s+/g, ' ').trim(),
    publishedTime: article.publishedTime || meta.published || null,
    excerpt: article.excerpt?.trim() || null,
    language: article.lang || meta.language || null,
    leadImage: meta.image ? absoluteUrl(meta.image, url) : null,
    contentHtml: html,
    images,
    textLength: article.textContent ? article.textContent.replace(/\s+/g, ' ').trim().length : 0
  }
}

/**
 * Clean feed-provided HTML (content:encoded) the same way as page content
 */
function cleanFeedHtml(html, baseUrl) {
  const { html: cleaned, images } = cleanContent(html || '', baseUrl)
  const dom = new JSDOM(`<!DOCTYPE html><body>${cleaned}</body>`)
  const textLength = dom.window.document.body.textContent.replace(/\s+/g, ' ').trim().length
  dom.window.close()
  return { contentHtml: cleaned, images, textLength }
}

/**
 * Plain-text opening of an article (first paragraphs, cut at a word boundary), used as the item
 * description so library cards can show it instead of a cover image.
 *
 * @param {string} contentHtml cleaned article HTML
 * @param {number} [maxLength]
 * @returns {string|null}
 */
function openingText(contentHtml, maxLength = 700) {
  if (!contentHtml) return null
  const dom = new JSDOM(`<!DOCTYPE html><body>${contentHtml}</body>`)
  const doc = dom.window.document
  let blocks = [...doc.querySelectorAll('p, blockquote, li, pre')].filter((el) => !el.parentElement.closest('p, blockquote, li, pre'))
  if (!blocks.length) blocks = [doc.body]
  const paragraphs = []
  let length = 0
  for (const el of blocks) {
    if (el.closest('figure, figcaption, table')) continue
    const text = el.textContent.replace(/\s+/g, ' ').trim()
    if (!text) continue
    paragraphs.push(text)
    length += text.length
    if (length >= maxLength) break
  }
  dom.window.close()
  let out = paragraphs.join('\n\n')
  if (!out) return null
  if (out.length > maxLength) {
    const cut = out.slice(0, maxLength)
    const lastSpace = cut.lastIndexOf(' ')
    out = (lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.\-–—]+$/, '') + '…'
  }
  return out
}

module.exports = { extractArticle, cleanFeedHtml, cleanContent, cleanByline, openingText }
