const crypto = require('crypto')
const htmlSanitizer = require('./htmlSanitizer')

const MAX_BOOKS_PER_LIBRARY = 25
const MAX_DESCRIPTION_LENGTH = 200

/**
 * @typedef NewBooksDigestSettings
 * @property {boolean} enabled - master switch for the schedule
 * @property {number} intervalDays - days between emails, also the number of days each email covers
 * @property {string|null} nextSendDate - YYYY-MM-DD in timeZone
 * @property {string} sendTime - HH:mm in timeZone
 * @property {string} timeZone - IANA time zone
 * @property {string|null} publicUrl - address users open the server at, without the router base path
 * @property {string[]} excludedLibraryIds
 * @property {number|null} coveredUntil - books added up to this time were already covered by a digest
 * @property {{ since: number, until: number, remaining: string[], attempts: number }|null} run - a send in progress, kept so a restart can finish it
 */

function getDefaultSettings() {
  return {
    enabled: false,
    intervalDays: 7,
    nextSendDate: null,
    sendTime: '09:00',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    publicUrl: null,
    excludedLibraryIds: [],
    coveredUntil: null,
    run: null
  }
}
module.exports.getDefaultSettings = getDefaultSettings

function isValidTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== 'string') return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !isNaN(parsed) && parsed.toISOString().startsWith(date)
}

/**
 * Validate the admin-editable settings
 *
 * @param {Object} payload
 * @param {string} routerBasePath - removed from the end of the public url, it is added back when building links
 * @returns {{ error?: string, values?: Partial<NewBooksDigestSettings> }}
 */
function validateSettings(payload, routerBasePath = '') {
  const values = {}
  if (!payload || typeof payload !== 'object') return { error: 'Invalid settings' }

  if (payload.enabled !== undefined) {
    if (typeof payload.enabled !== 'boolean') return { error: 'Invalid enabled value' }
    values.enabled = payload.enabled
  }
  if (payload.intervalDays !== undefined) {
    const days = Number(payload.intervalDays)
    if (!Number.isInteger(days) || days < 1 || days > 365) return { error: 'Days must be a whole number from 1 to 365' }
    values.intervalDays = days
  }
  if (payload.nextSendDate !== undefined) {
    if (!isValidDate(payload.nextSendDate)) return { error: 'Choose a date for the next email' }
    values.nextSendDate = payload.nextSendDate
  }
  if (payload.sendTime !== undefined) {
    if (typeof payload.sendTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(payload.sendTime)) return { error: 'Choose a time to send' }
    values.sendTime = payload.sendTime
  }
  if (payload.timeZone !== undefined) {
    if (!isValidTimeZone(payload.timeZone)) return { error: 'Unknown time zone' }
    values.timeZone = payload.timeZone
  }
  if (payload.publicUrl !== undefined) {
    let url
    try {
      url = new URL(String(payload.publicUrl).trim())
    } catch {
      return { error: 'Enter the full public address, such as https://books.example.com' }
    }
    if (!['http:', 'https:'].includes(url.protocol)) return { error: 'The public address must start with http:// or https://' }
    let path = url.pathname.replace(/\/+$/, '')
    if (routerBasePath && path.endsWith(routerBasePath)) path = path.slice(0, -routerBasePath.length)
    values.publicUrl = url.origin + path
  }
  if (payload.excludedLibraryIds !== undefined) {
    if (!Array.isArray(payload.excludedLibraryIds) || payload.excludedLibraryIds.some((id) => typeof id !== 'string')) return { error: 'Invalid library list' }
    values.excludedLibraryIds = [...payload.excludedLibraryIds]
  }
  return { values }
}
module.exports.validateSettings = validateSettings

/**
 * Convert a wall clock date and time in a time zone to a timestamp
 *
 * @param {string} date - YYYY-MM-DD
 * @param {string} time - HH:mm
 * @param {string} timeZone
 * @returns {number}
 */
function zonedTimeToTimestamp(date, time, timeZone) {
  const wanted = Date.parse(`${date}T${time}:00Z`)
  const format = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  const offsetAt = (timestamp) => {
    const parts = {}
    for (const { type, value } of format.formatToParts(timestamp)) parts[type] = Number(value)
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - timestamp
  }
  // The second pass corrects the offset when a daylight saving change is nearby
  const guess = wanted - offsetAt(wanted)
  return wanted - offsetAt(guess)
}
module.exports.zonedTimeToTimestamp = zonedTimeToTimestamp

/**
 * @param {NewBooksDigestSettings} settings
 * @returns {number|null}
 */
function getNextSendAt(settings) {
  if (!settings.nextSendDate) return null
  return zonedTimeToTimestamp(settings.nextSendDate, settings.sendTime, settings.timeZone)
}
module.exports.getNextSendAt = getNextSendAt

/**
 * Next send date after now, stepping by the interval so the weekday is kept
 *
 * @param {NewBooksDigestSettings} settings
 * @param {number} now
 * @returns {string} YYYY-MM-DD
 */
function getFollowingSendDate(settings, now) {
  const date = new Date(`${settings.nextSendDate}T00:00:00Z`)
  let next = settings.nextSendDate
  while (zonedTimeToTimestamp(next, settings.sendTime, settings.timeZone) <= now) {
    date.setUTCDate(date.getUTCDate() + settings.intervalDays)
    next = date.toISOString().slice(0, 10)
  }
  return next
}
module.exports.getFollowingSendDate = getFollowingSendDate

function getUnsubscribeSignature(userId, secret) {
  return crypto.createHmac('sha256', secret).update(`new-books-unsubscribe:${userId}`).digest('hex')
}
module.exports.getUnsubscribeSignature = getUnsubscribeSignature

function isValidUnsubscribeSignature(userId, signature, secret) {
  if (typeof userId !== 'string' || typeof signature !== 'string') return false
  const expected = Buffer.from(getUnsubscribeSignature(userId, secret))
  const actual = Buffer.from(signature)
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
}
module.exports.isValidUnsubscribeSignature = isValidUnsubscribeSignature

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}
module.exports.escapeHtml = escapeHtml

function shortDescription(html) {
  // Keep words apart where a tag was the only thing between them
  const text = htmlSanitizer
    .stripAllTags(String(html || '').replace(/</g, ' <'))
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= MAX_DESCRIPTION_LENGTH) return text
  return text.slice(0, MAX_DESCRIPTION_LENGTH).replace(/\s+\S*$/, '') + '…'
}

/**
 * Library items this user may see, grouped by library in display order
 *
 * @param {import('../models/User')} user
 * @param {import('../models/LibraryItem')[]} libraryItems - newest first, with media loaded
 * @param {import('../models/Library')[]} libraries - in display order
 */
function getSectionsForUser(user, libraryItems, libraries) {
  const accessible = libraryItems.filter((li) => li.media && user.checkCanAccessLibraryItem(li))
  return libraries
    .map((library) => ({ library, items: accessible.filter((li) => li.libraryId === library.id) }))
    .filter((section) => section.items.length)
}
module.exports.getSectionsForUser = getSectionsForUser

function getFormatLabel(libraryItem, library) {
  if (library.settings?.articlesLibrary) return 'Article'
  const formats = []
  if (libraryItem.media.duration > 0) formats.push('Audiobook')
  if (libraryItem.media.ebookFile) formats.push('Ebook')
  return formats.join(' + ')
}

/**
 * @param {Object} options
 * @param {ReturnType<typeof getSectionsForUser>} options.sections
 * @param {number} options.since
 * @param {number} options.until
 * @param {string} options.timeZone
 * @param {string} options.baseUrl - public url including the router base path
 * @param {string|null} options.unsubscribeUrl - null in previews, so the link can't unsubscribe the user being previewed
 * @returns {{ subject: string, html: string, text: string, bookCount: number }}
 */
function renderDigest({ sections, since, until, timeZone, baseUrl, unsubscribeUrl }) {
  const bookCount = sections.reduce((total, section) => total + section.items.length, 0)
  const countLabel = `${bookCount} new ${bookCount === 1 ? 'book' : 'books'}`
  const formatDate = (timestamp) => new Date(timestamp).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone })
  const range = `${formatDate(since)} to ${formatDate(until)}`

  const htmlSections = []
  const textSections = []

  for (const { library, items } of sections) {
    const rows = []
    const textRows = []
    for (const li of items.slice(0, MAX_BOOKS_PER_LIBRARY)) {
      const { media } = li
      const url = `${baseUrl}/item/${li.id}`
      const title = media.title || 'Untitled'
      const authors = (media.authors || []).map((a) => a.name).join(', ')
      const series = (media.series || []).map((s) => (s.bookSeries?.sequence ? `${s.name} #${s.bookSeries.sequence}` : s.name)).join(', ')
      const details = [series, getFormatLabel(li, library)].filter(Boolean).join(' · ')
      const description = shortDescription(media.description)
      const cover = media.coverPath ? `<a href="${escapeHtml(url)}"><img src="${escapeHtml(`${baseUrl}/api/items/${li.id}/cover?width=160&format=jpeg`)}" width="80" alt="" style="display:block;border:0;border-radius:3px"></a>` : ''

      rows.push(
        `<tr><td width="80" valign="top" style="padding:0 16px 20px 0">${cover}</td><td valign="top" style="padding:0 0 20px">` +
          `<a href="${escapeHtml(url)}" style="color:#1a1a1a;font-size:16px;font-weight:bold;text-decoration:none">${escapeHtml(title)}</a>` +
          (authors ? `<div style="font-size:14px">${escapeHtml(authors)}</div>` : '') +
          (details ? `<div style="color:#666;font-size:13px">${escapeHtml(details)}</div>` : '') +
          (description ? `<div style="color:#444;font-size:13px;padding-top:6px">${escapeHtml(description)}</div>` : '') +
          `</td></tr>`
      )
      textRows.push([`* ${title}${authors ? ` by ${authors}` : ''}`, details && `  ${details}`, `  ${url}`].filter(Boolean).join('\n'))
    }

    const hidden = items.length - MAX_BOOKS_PER_LIBRARY
    const libraryUrl = `${baseUrl}/library/${library.id}/bookshelf`
    if (hidden > 0) {
      rows.push(`<tr><td colspan="2" style="padding:0 0 20px;font-size:14px"><a href="${escapeHtml(libraryUrl)}" style="color:#1a5fb4">and ${hidden} more in ${escapeHtml(library.name)}</a></td></tr>`)
      textRows.push(`and ${hidden} more: ${libraryUrl}`)
    }

    htmlSections.push(`<h2 style="font-size:18px;margin:24px 0 16px;padding-bottom:6px;border-bottom:1px solid #ddd">${escapeHtml(library.name)}</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('\n')}</table>`)
    textSections.push(`${library.name}\n\n${textRows.join('\n\n')}`)
  }

  const empty = 'No new books in the libraries this person can see.'
  const unsubscribeHtml = unsubscribeUrl ? `<a href="${escapeHtml(unsubscribeUrl)}" style="color:#666">Unsubscribe</a>` : '<u>Unsubscribe</u> (turned off in previews and tests)'

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${countLabel} on Bookfire</title></head>
<body style="margin:0;padding:0;background:#fff;color:#1a1a1a;font-family:Helvetica,Arial,sans-serif;line-height:1.4">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
<h1 style="font-size:24px;margin:0">${countLabel} on <a href="${escapeHtml(baseUrl)}/" style="color:#1a1a1a">Bookfire</a></h1>
<div style="color:#666;font-size:14px">Added ${escapeHtml(range)}</div>
${htmlSections.join('\n') || `<p>${empty}</p>`}
<div style="color:#666;font-size:12px;border-top:1px solid #ddd;padding-top:12px;margin-top:12px">You get this because new book emails are on for your Bookfire account. ${unsubscribeHtml}</div>
</div></body></html>`

  const text = [`${countLabel} on Bookfire\nAdded ${range}`, ...(textSections.length ? textSections : [empty]), unsubscribeUrl ? `Unsubscribe: ${unsubscribeUrl}` : ''].filter(Boolean).join('\n\n\n')

  return { subject: `${countLabel} on Bookfire`, html, text, bookCount }
}
module.exports.renderDigest = renderDigest
