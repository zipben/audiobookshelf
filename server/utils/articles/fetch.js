const axios = require('axios')
const ssrfFilter = require('ssrf-req-filter')

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src|_hsenc|_hsmi|mkt_tok|cmpid|ncid|ocid|sr_share|smid|s_cid)$/i

/**
 * Validate and normalize a user supplied URL: http(s) only, no fragment, tracking params removed
 *
 * @param {string} input
 * @returns {string}
 */
function normalizeUrl(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('URL is required')
  let url
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Invalid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https URLs are supported')
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key)
  }
  return url.toString()
}

function agentsFor(url) {
  if (global.DisableSsrfRequestFilter?.(url)) return {}
  // One agent per protocol so redirects between http and https stay filtered
  return { httpAgent: ssrfFilter('http://localhost'), httpsAgent: ssrfFilter('https://localhost') }
}

/**
 * GET a URL as a Buffer, SSRF filtered, with a size cap
 *
 * @param {string} url
 * @param {{accept?:string, maxBytes?:number, timeout?:number}} [options]
 * @returns {Promise<{buffer:Buffer, contentType:string, finalUrl:string}>}
 */
async function fetchUrl(url, options = {}) {
  const maxBytes = options.maxBytes || 10 * 1024 * 1024
  const res = await axios({
    url,
    method: 'GET',
    responseType: 'arraybuffer',
    timeout: options.timeout || 30000,
    maxContentLength: maxBytes,
    maxBodyLength: maxBytes,
    maxRedirects: 5,
    headers: {
      Accept: options.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'User-Agent': USER_AGENT
    },
    ...agentsFor(url)
  })
  return {
    buffer: Buffer.from(res.data),
    contentType: String(res.headers['content-type'] || ''),
    finalUrl: res.request?.res?.responseUrl || url
  }
}

/**
 * Decode a text response using the charset from the content-type header or XML/HTML declaration
 *
 * @param {Buffer} buffer
 * @param {string} contentType
 * @returns {string}
 */
function decodeText(buffer, contentType = '') {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]
  if (!charset) {
    const head = buffer.subarray(0, 2048).toString('latin1')
    charset = /<\?xml[^>]+encoding=["']([\w-]+)["']/i.exec(head)?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1]
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(buffer)
  } catch {
    return new TextDecoder('utf-8').decode(buffer)
  }
}

/**
 * Turn an axios/network error into a short user facing message
 */
function describeFetchError(error) {
  if (error.response) return `Site responded with HTTP ${error.response.status}`
  if (error.code === 'ECONNABORTED') return 'Timed out fetching the page'
  if (/maxContentLength/i.test(error.message)) return 'Page is too large'
  if (/ssrf|private|blocked/i.test(error.message)) return 'URL points at a private address'
  return error.message || 'Fetch failed'
}

module.exports = { normalizeUrl, fetchUrl, decodeText, describeFetchError, USER_AGENT }
