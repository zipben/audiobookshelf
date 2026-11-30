const sharp = require('sharp')
const Logger = require('../../Logger')
const { fetchUrl, describeFetchError } = require('./fetch')
const { extractArticle, cleanFeedHtml, openingText } = require('./extract')
const { buildEpub, buildSidecarOpf, fragmentToXhtml } = require('./epub')

const MIN_TEXT_LENGTH = 200
const MAX_IMAGES = 40
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 30 * 1024 * 1024
const IMAGE_CONCURRENCY = 4

/**
 * Normalize any image to a reader-friendly JPEG (or PNG when it has transparency), max 1600px
 *
 * @param {Buffer} buffer
 * @returns {Promise<{data:Buffer, mediaType:string, ext:string}|null>}
 */
async function normalizeImage(buffer, maxSize = 1600) {
  try {
    const img = sharp(buffer, { animated: false, failOn: 'none' }).rotate().resize({ width: maxSize, height: maxSize, fit: 'inside', withoutEnlargement: true })
    const meta = await sharp(buffer, { animated: false, failOn: 'none' }).metadata()
    if (!meta.width || !meta.height || meta.width < 32 || meta.height < 32) return null // tracking pixels / spacers
    if (meta.hasAlpha && meta.format === 'png') {
      return { data: await img.png({ compressionLevel: 9 }).toBuffer(), mediaType: 'image/png', ext: 'png' }
    }
    return { data: await img.flatten({ background: '#ffffff' }).jpeg({ quality: 80, mozjpeg: true }).toBuffer(), mediaType: 'image/jpeg', ext: 'jpg' }
  } catch (error) {
    Logger.debug(`[ArticleCapture] Skipping undecodable image: ${error.message}`)
    return null
  }
}

/**
 * Download and normalize article images with caps
 *
 * @param {string[]} urls
 * @returns {Promise<Map<string, {data:Buffer, mediaType:string, ext:string}>>}
 */
async function downloadImages(urls) {
  const unique = [...new Set(urls)].slice(0, MAX_IMAGES)
  const results = new Map()
  let totalBytes = 0
  let index = 0
  const worker = async () => {
    while (index < unique.length) {
      const url = unique[index++]
      if (totalBytes > MAX_TOTAL_IMAGE_BYTES) return
      try {
        const { buffer, contentType } = await fetchUrl(url, { accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', maxBytes: MAX_IMAGE_BYTES, timeout: 20000 })
        if (contentType && !/^image\//i.test(contentType) && !/octet-stream/i.test(contentType)) continue
        if (/svg/i.test(contentType)) continue
        const normalized = await normalizeImage(buffer)
        if (!normalized) continue
        totalBytes += normalized.data.length
        results.set(url, normalized)
      } catch (error) {
        Logger.debug(`[ArticleCapture] Image "${url}" failed: ${describeFetchError(error)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: IMAGE_CONCURRENCY }, worker))
  return results
}

function looksLikePdf(buffer, contentType) {
  return /application\/pdf/i.test(contentType) || buffer.subarray(0, 5).toString('latin1') === '%PDF-'
}

/**
 * Fetch a URL and turn it into either an EPUB article or a PDF.
 * Feed entries pass their own HTML as a fallback for pages that block scraping.
 *
 * @param {string} url
 * @param {{feedEntry?:{title?:string, author?:string, published?:string, contentHtml?:string}, feedTitle?:string, uid:string}} options
 * @returns {Promise<{type:'epub'|'pdf', title:string, author:string|null, site:string, published:string|null, files:{name:string, data:Buffer|string}[], sourceUrl:string}>}
 */
async function captureArticle(url, options) {
  const { feedEntry = null, feedTitle = null, uid } = options
  let page = null
  let fetchError = null
  try {
    page = await fetchUrl(url)
  } catch (error) {
    fetchError = describeFetchError(error)
    Logger.warn(`[ArticleCapture] Fetch failed for "${url}": ${fetchError}`)
  }

  const host = new URL(page?.finalUrl || url).hostname.replace(/^www\./, '')

  if (page && looksLikePdf(page.buffer, page.contentType)) {
    let name = new URL(page.finalUrl).pathname.split('/').pop() || ''
    try {
      name = decodeURIComponent(name)
    } catch {}
    name = name.replace(/\.pdf$/i, '') || feedEntry?.title || 'document'
    const title = feedEntry?.title || name.replace(/[-_]+/g, ' ').trim()
    const author = feedEntry?.author || null
    return {
      type: 'pdf',
      title,
      author,
      site: feedTitle || host,
      published: feedEntry?.published || null,
      sourceUrl: page.finalUrl,
      files: [
        { name: 'document.pdf', data: page.buffer },
        { name: 'metadata.opf', data: buildSidecarOpf({ title, author: author || feedTitle || host, publisher: feedTitle || host, date: feedEntry?.published, seriesName: feedTitle, sourceUrl: page.finalUrl }) }
      ]
    }
  }

  let article = null
  if (page && /html|xml|text\/plain|^$/i.test(page.contentType)) {
    try {
      article = extractArticle(page.buffer, page.finalUrl, page.contentType)
    } catch (error) {
      Logger.warn(`[ArticleCapture] Extraction failed for "${url}": ${error.message}`)
    }
  }

  // Feed-provided full text wins when the page extraction came back short (paywall teaser, JS shell, blocked fetch)
  if (feedEntry?.contentHtml) {
    const fromFeed = cleanFeedHtml(feedEntry.contentHtml, page?.finalUrl || url)
    if (!article || fromFeed.textLength > article.textLength * 1.2) {
      article = {
        title: feedEntry.title || article?.title || host,
        byline: feedEntry.author || article?.byline || null,
        siteName: article?.siteName || feedTitle || host,
        publishedTime: feedEntry.published || article?.publishedTime || null,
        excerpt: article?.excerpt || null,
        language: article?.language || null,
        leadImage: article?.leadImage || null,
        contentHtml: fromFeed.contentHtml,
        images: fromFeed.images,
        textLength: fromFeed.textLength
      }
    }
  }

  if (!article || article.textLength < MIN_TEXT_LENGTH) {
    if (fetchError) throw new Error(fetchError)
    throw new Error('Could not find the article text on that page (paywalled or script-only page?)')
  }

  if (feedEntry) {
    article.title = feedEntry.title || article.title
    article.byline = article.byline || feedEntry.author || null
    article.publishedTime = article.publishedTime || feedEntry.published || null
  }

  const sourceUrl = page?.finalUrl || url
  const imageData = await downloadImages(article.images)
  const imageMap = new Map()
  const images = []
  let n = 0
  for (const [src, img] of imageData) {
    const href = `images/img${++n}.${img.ext}`
    imageMap.set(src, href)
    images.push({ href, data: img.data, mediaType: img.mediaType })
  }

  let cover = null
  const coverUrl = article.leadImage || article.images[0]
  if (coverUrl) {
    try {
      const raw = imageData.has(coverUrl) ? null : (await fetchUrl(coverUrl, { accept: 'image/*', maxBytes: MAX_IMAGE_BYTES, timeout: 20000 })).buffer
      const normalized = raw ? await normalizeImage(raw, 1200) : imageData.get(coverUrl)
      if (normalized) cover = normalized
    } catch (error) {
      Logger.debug(`[ArticleCapture] Cover "${coverUrl}" failed: ${describeFetchError(error)}`)
    }
  }

  const site = article.siteName || feedTitle || host
  const author = article.byline || null
  const epub = await buildEpub({
    uid,
    title: article.title,
    author: author || site,
    publisher: site,
    language: article.language,
    date: article.publishedTime,
    description: article.excerpt,
    sourceUrl,
    bodyXhtml: fragmentToXhtml(article.contentHtml, imageMap),
    images,
    cover
  })

  const files = [
    { name: 'article.epub', data: epub },
    { name: 'metadata.opf', data: buildSidecarOpf({ title: article.title, author: author || site, publisher: site, date: article.publishedTime, description: openingText(article.contentHtml) || article.excerpt, seriesName: feedTitle, language: article.language, sourceUrl }) }
  ]
  if (cover) files.push({ name: `cover.${cover.ext}`, data: cover.data })

  return { type: 'epub', title: article.title, author, site, published: article.publishedTime, sourceUrl, files }
}

module.exports = { captureArticle, normalizeImage, MIN_TEXT_LENGTH }
