const { xmlToJSON } = require('../index')

/** xml2js values are strings, {_: text, $: attrs} objects, or arrays of either */
function text(value) {
  if (value == null) return null
  if (Array.isArray(value)) return text(value[0])
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'object') {
    if (typeof value._ === 'string') return value._.trim() || null
    return null
  }
  return String(value)
}

function attr(value, name) {
  const v = Array.isArray(value) ? value[0] : value
  return v?.$?.[name] ?? null
}

function toIso(dateStr) {
  if (!dateStr) return null
  const d = new Date(dateStr)
  return isNaN(d) ? null : d.toISOString()
}

function resolve(href, base) {
  if (!href) return null
  try {
    const url = new URL(href, base || undefined)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function atomLink(links, base) {
  if (!Array.isArray(links)) return null
  const alt = links.find((l) => !l?.$?.rel || l.$.rel === 'alternate') || null
  return resolve(alt?.$?.href, base)
}

function parseRssItem(item, base) {
  const link = resolve(text(item.link) || (attr(item.guid, 'isPermaLink') !== 'false' ? text(item.guid) : null), base)
  const guid = text(item.guid) || link || [text(item.title), text(item.pubDate)].filter(Boolean).join('|') || null
  return {
    guid,
    link,
    title: text(item.title),
    author: text(item['dc:creator']) || text(item.author),
    published: toIso(text(item.pubDate) || text(item['dc:date'])),
    contentHtml: text(item['content:encoded']) || text(item.description)
  }
}

function parseAtomEntry(entry, base) {
  const link = atomLink(entry.link, base)
  const content = text(entry.content) || text(entry.summary)
  return {
    guid: text(entry.id) || link,
    link,
    title: text(entry.title),
    author: text(entry.author?.[0]?.name),
    published: toIso(text(entry.published) || text(entry.updated)),
    contentHtml: content
  }
}

/**
 * Parse an RSS 2.0, RSS 1.0 (RDF) or Atom feed
 *
 * @param {string} xml
 * @param {string} [feedUrl] used to resolve relative links
 * @returns {Promise<{title:string|null, siteUrl:string|null, entries:{guid:string, link:string|null, title:string|null, author:string|null, published:string|null, contentHtml:string|null}[]}|null>}
 */
async function parseFeed(xml, feedUrl) {
  const json = await xmlToJSON(xml)
  if (!json) return null

  let result = null
  if (json.rss?.channel?.[0]) {
    const channel = json.rss.channel[0]
    const siteUrl = resolve(text(channel.link), feedUrl)
    result = {
      title: text(channel.title),
      siteUrl,
      entries: (channel.item || []).map((i) => parseRssItem(i, siteUrl || feedUrl))
    }
  } else if (json.feed) {
    const feed = json.feed
    const siteUrl = atomLink(feed.link, feedUrl)
    result = {
      title: text(feed.title),
      siteUrl,
      entries: (feed.entry || []).map((e) => parseAtomEntry(e, siteUrl || feedUrl))
    }
  } else if (json['rdf:RDF']) {
    const rdf = json['rdf:RDF']
    const channel = rdf.channel?.[0] || {}
    const siteUrl = resolve(text(channel.link), feedUrl)
    result = {
      title: text(channel.title),
      siteUrl,
      entries: (rdf.item || []).map((i) => parseRssItem(i, siteUrl || feedUrl))
    }
  }
  if (!result) return null
  result.entries = result.entries.filter((e) => e.guid && (e.link || e.contentHtml))
  return result
}

module.exports = { parseFeed }
