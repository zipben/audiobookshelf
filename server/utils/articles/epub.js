const { PassThrough } = require('stream')
const { JSDOM } = require('jsdom')
const archiver = require('../../libs/archiver')

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
}

/**
 * Serialize a cleaned HTML fragment to XHTML, pointing <img> at packaged files.
 * Images whose URL is not in imageMap are removed.
 *
 * @param {string} html cleaned fragment (see extract.cleanContent)
 * @param {Map<string,string>} imageMap remote URL -> package-relative href (e.g. "images/img1.jpg")
 * @returns {string}
 */
function fragmentToXhtml(html, imageMap = new Map()) {
  const dom = new JSDOM(`<!DOCTYPE html><body><div id="root">${html}</div></body>`)
  const doc = dom.window.document
  const root = doc.getElementById('root')
  for (const img of [...root.querySelectorAll('img')]) {
    const href = imageMap.get(img.getAttribute('src'))
    if (href) img.setAttribute('src', href)
    else img.remove()
  }
  const serializer = new dom.window.XMLSerializer()
  const xhtml = [...root.childNodes].map((n) => serializer.serializeToString(n)).join('\n')
  dom.window.close()
  // Children are already in the XHTML namespace via the <html> wrapper
  return xhtml.replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, '')
}

function formatDate(date) {
  if (!date) return null
  const d = new Date(date)
  return isNaN(d) ? null : d.toISOString().slice(0, 10)
}

/**
 * Build a single-chapter EPUB 3 (with EPUB 2 NCX for older readers / kepubify)
 *
 * @param {Object} opts
 * @param {string} opts.uid stable identifier (e.g. urn:uuid:...)
 * @param {string} opts.title
 * @param {string} [opts.author]
 * @param {string} [opts.publisher]
 * @param {string} [opts.language]
 * @param {string} [opts.date]
 * @param {string} [opts.description]
 * @param {string} [opts.sourceUrl]
 * @param {string} opts.bodyXhtml chapter body (from fragmentToXhtml)
 * @param {{href:string, data:Buffer, mediaType:string}[]} [opts.images]
 * @param {{data:Buffer, mediaType:string, ext:string}} [opts.cover]
 * @returns {Promise<Buffer>}
 */
async function buildEpub(opts) {
  const lang = escapeXml((opts.language || 'en').split(/[-_]/)[0] || 'en')
  const title = escapeXml(opts.title || 'Untitled')
  const date = formatDate(opts.date)
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const images = opts.images || []

  const headerBits = []
  if (opts.author) headerBits.push(`<span class="byline">${escapeXml(opts.author)}</span>`)
  if (opts.publisher) headerBits.push(`<span class="site">${escapeXml(opts.publisher)}</span>`)
  if (date) headerBits.push(`<span class="date">${date}</span>`)

  const chapter = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head>
<meta charset="utf-8"/>
<title>${title}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
<section epub:type="chapter">
<h1 class="article-title">${title}</h1>
${headerBits.length ? `<p class="article-meta">${headerBits.join(' · ')}</p>` : ''}
${opts.bodyXhtml || ''}
${opts.sourceUrl ? `<hr/>\n<p class="article-source">Source: <a href="${escapeXml(opts.sourceUrl)}">${escapeXml(opts.sourceUrl)}</a></p>` : ''}
</section>
</body>
</html>
`

  const css = `body { margin: 0 4%; line-height: 1.5; }
h1.article-title { font-size: 1.6em; line-height: 1.2; margin: 0.5em 0 0.3em; }
p.article-meta { font-size: 0.85em; opacity: 0.75; margin-bottom: 1.5em; }
p.article-source { font-size: 0.75em; opacity: 0.7; word-break: break-all; }
img { max-width: 100%; height: auto; display: block; margin: 1em auto; }
figcaption { font-size: 0.85em; opacity: 0.8; text-align: center; }
blockquote { margin: 1em 1.5em; font-style: italic; }
pre { white-space: pre-wrap; font-size: 0.85em; }
table { border-collapse: collapse; } td, th { border: 1px solid #888; padding: 0.2em 0.4em; }
`

  const nav = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><meta charset="utf-8"/><title>${title}</title></head>
<body>
<nav epub:type="toc" id="toc"><ol><li><a href="article.xhtml">${title}</a></li></ol></nav>
</body>
</html>
`

  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${escapeXml(opts.uid)}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${title}</text></docTitle>
<navMap><navPoint id="np1" playOrder="1"><navLabel><text>${title}</text></navLabel><content src="article.xhtml"/></navPoint></navMap>
</ncx>
`

  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="css" href="style.css" media-type="text/css"/>`,
    `<item id="article" href="article.xhtml" media-type="application/xhtml+xml"/>`,
    ...images.map((img, i) => `<item id="img${i + 1}" href="${escapeXml(img.href)}" media-type="${img.mediaType}"/>`)
  ]
  if (opts.cover) manifest.push(`<item id="cover-image" href="cover.${opts.cover.ext}" media-type="${opts.cover.mediaType}" properties="cover-image"/>`)

  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">${escapeXml(opts.uid)}</dc:identifier>
<dc:title>${title}</dc:title>
<dc:language>${lang}</dc:language>
${opts.author ? `<dc:creator id="author">${escapeXml(opts.author)}</dc:creator>\n<meta refines="#author" property="role" scheme="marc:relators">aut</meta>` : ''}
${opts.publisher ? `<dc:publisher>${escapeXml(opts.publisher)}</dc:publisher>` : ''}
${date ? `<dc:date>${date}</dc:date>` : ''}
${opts.description ? `<dc:description>${escapeXml(opts.description)}</dc:description>` : ''}
${opts.sourceUrl ? `<dc:source>${escapeXml(opts.sourceUrl)}</dc:source>` : ''}
<meta property="dcterms:modified">${modified}</meta>
${opts.cover ? '<meta name="cover" content="cover-image"/>' : ''}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx">
<itemref idref="article"/>
</spine>
</package>
`

  const container = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`

  const archive = archiver('zip', { zlib: { level: 6 } })
  const sink = new PassThrough()
  const chunks = []
  sink.on('data', (c) => chunks.push(c))
  const done = new Promise((resolve, reject) => {
    sink.on('end', resolve)
    archive.on('error', reject)
    sink.on('error', reject)
  })
  archive.pipe(sink)
  // The mimetype file must be first and stored uncompressed per the epub spec
  archive.append(Buffer.from('application/epub+zip', 'ascii'), { name: 'mimetype', store: true })
  archive.append(container, { name: 'META-INF/container.xml' })
  archive.append(opf, { name: 'OEBPS/content.opf' })
  archive.append(nav, { name: 'OEBPS/nav.xhtml' })
  archive.append(ncx, { name: 'OEBPS/toc.ncx' })
  archive.append(css, { name: 'OEBPS/style.css' })
  archive.append(chapter, { name: 'OEBPS/article.xhtml' })
  for (const img of images) archive.append(img.data, { name: `OEBPS/${img.href}`, store: true })
  if (opts.cover) archive.append(opts.cover.data, { name: `OEBPS/cover.${opts.cover.ext}`, store: true })
  await archive.finalize()
  await done
  return Buffer.concat(chunks)
}

/**
 * Sidecar metadata.opf read by Bookfire's OPF scanner (title, author, publisher, date, description, series, tags)
 */
function buildSidecarOpf({ title, author, publisher, date, description, seriesName, language, sourceUrl, tags = ['Article'] }) {
  const d = formatDate(date)
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:title>${escapeXml(title)}</dc:title>
${author ? `<dc:creator opf:role="aut">${escapeXml(author)}</dc:creator>` : ''}
${publisher ? `<dc:publisher>${escapeXml(publisher)}</dc:publisher>` : ''}
${d ? `<dc:date>${d}</dc:date>` : ''}
${language ? `<dc:language>${escapeXml(language)}</dc:language>` : ''}
${description || sourceUrl ? `<dc:description>${escapeXml([description, sourceUrl ? `Source: ${sourceUrl}` : null].filter(Boolean).join('\n\n'))}</dc:description>` : ''}
${sourceUrl ? `<dc:source>${escapeXml(sourceUrl)}</dc:source>` : ''}
${tags.map((t) => `<dc:tag>${escapeXml(t)}</dc:tag>`).join('\n')}
${seriesName ? `<meta name="calibre:series" content="${escapeXml(seriesName)}"/>` : ''}
</metadata>
</package>
`
}

module.exports = { buildEpub, buildSidecarOpf, fragmentToXhtml, escapeXml }
