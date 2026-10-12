import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import { ALIGNER_VERSION, runJob, setChildrenPaused } from './pipeline.js'

const PORT = Number(process.env.PORT) || 8790
const READALONG_DIR = process.env.READALONG_DIR || '/readalong'
// Optional shared secret; the service is only reachable on the compose network
const TOKEN = process.env.ALIGNER_TOKEN || ''

/**
 * @typedef JobState
 * @property {string} key
 * @property {'queued'|'aligning'|'ready'|'failed'} state
 * @property {number} progress 0..1
 * @property {string|null} error
 * @property {number} queuedAt
 * @property {number|null} startedAt
 * @property {number|null} finishedAt
 * @property {number} pausedMs time spent paused while aligning, left out of the ETA
 * @property {import('./pipeline.js').Job} job
 */

/** @type {Map<string, JobState>} */
const jobs = new Map()
/** @type {string[]} */
const queue = []
let running = false
// Paused: the running job is frozen and no queued job starts. Not kept across restarts.
let paused = false
let pausedAt = null
// Finished and failed jobs stay listed this long, so a status panel can show them
const RECENT_MS = 6 * 60 * 60 * 1000

function log(...args) {
  console.log(new Date().toISOString(), ...args)
}

async function readMapSummary(key) {
  try {
    const map = JSON.parse(await readFile(join(READALONG_DIR, key, 'map.json'), 'utf8'))
    return { coverage: map.coverage, alignerVersion: map.alignerVersion }
  } catch {
    return null
  }
}

/** @param {boolean} pause */
function setPaused(pause) {
  if (pause === paused) return
  paused = pause
  setChildrenPaused(pause)
  if (pause) {
    pausedAt = Date.now()
    log('paused')
  } else {
    const pausedFor = Date.now() - pausedAt
    for (const state of jobs.values()) if (state.state === 'aligning') state.pausedMs += pausedFor
    pausedAt = null
    log(`resumed after ${Math.round(pausedFor / 60000)} min`)
    pump()
  }
}

async function pump() {
  if (running || paused) return
  const key = queue.shift()
  if (!key) return
  const state = jobs.get(key)
  running = true
  state.state = 'aligning'
  state.startedAt = Date.now()
  log(`[${key}] aligning ${state.job.title || state.job.epubPath}`)
  const started = state.startedAt
  try {
    let lastLogged = 0
    await runJob(state.job, join(READALONG_DIR, key), (progress) => {
      state.progress = progress
      if (progress - lastLogged >= 0.1) {
        lastLogged = progress
        log(`[${key}] ${Math.round(progress * 100)}%`)
      }
    })
    state.state = 'ready'
    state.progress = 1
    log(`[${key}] ready in ${Math.round((Date.now() - started) / 60000)} min`)
  } catch (error) {
    state.state = 'failed'
    state.error = error.message
    log(`[${key}] failed: ${error.message}`)
  } finally {
    state.finishedAt = Date.now()
    running = false
    pump()
  }
}

/** @param {any} body */
function validateJob(body) {
  if (!body || typeof body !== 'object') return 'Expected a JSON body'
  if (typeof body.key !== 'string' || !/^[a-f0-9]{16,128}$/.test(body.key)) return 'key must be a hex hash'
  if (typeof body.epubPath !== 'string' || !isAbsolute(body.epubPath)) return 'epubPath must be an absolute path'
  if (!Array.isArray(body.audioFiles) || !body.audioFiles.length || !body.audioFiles.every((f) => typeof f === 'string' && isAbsolute(f))) {
    return 'audioFiles must be a non-empty list of absolute paths'
  }
  if (body.language != null && typeof body.language !== 'string') return 'language must be a string'
  if (body.title != null && (typeof body.title !== 'string' || body.title.length > 300)) return 'title must be a short string'
  return null
}

async function statusOf(key) {
  const state = jobs.get(key)
  if (state && state.state !== 'ready') {
    return { key, state: state.state, progress: state.progress, error: state.error, queuePosition: queue.indexOf(key) + 1 || null }
  }
  // Maps on disk survive restarts, so a ready job is answered from disk
  const summary = await readMapSummary(key)
  if (summary) return { key, state: 'ready', progress: 1, error: null, ...summary }
  return null
}

/**
 * Everything the aligner knows about since it started: the running job, the queue
 * in order, and jobs that finished or failed recently. Used by status panels.
 */
function listJobs() {
  const now = Date.now()
  const describe = (state) => {
    const job = {
      key: state.key,
      title: state.job.title || null,
      state: state.state,
      progress: state.progress,
      error: state.error,
      queuedAt: state.queuedAt,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      etaSeconds: null
    }
    // Progress is reported per audio chunk, so wait for a little before guessing
    if (state.state === 'aligning' && state.progress > 0.02) {
      const pausedMs = state.pausedMs + (paused ? now - pausedAt : 0)
      const elapsed = (now - state.startedAt - pausedMs) / 1000
      job.etaSeconds = Math.round((elapsed / state.progress) * (1 - state.progress))
    }
    return job
  }
  const all = [...jobs.values()]
  return {
    alignerVersion: ALIGNER_VERSION,
    paused,
    running: all.filter((s) => s.state === 'aligning').map(describe),
    queued: queue.map((key) => describe(jobs.get(key))),
    recent: all
      .filter((s) => ['ready', 'failed'].includes(s.state) && now - s.finishedAt < RECENT_MS)
      .sort((a, b) => b.finishedAt - a.finishedAt)
      .map(describe)
  }
}

const server = createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  try {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'Unauthorized' })
    const url = new URL(req.url, 'http://aligner')

    if (req.method === 'GET' && url.pathname === '/health') {
      return send(200, { ok: true, alignerVersion: ALIGNER_VERSION, running, paused, queued: queue.length })
    }

    if (req.method === 'POST' && (url.pathname === '/pause' || url.pathname === '/resume')) {
      setPaused(url.pathname === '/pause')
      return send(200, { paused })
    }

    if (req.method === 'POST' && url.pathname === '/jobs') {
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 1e6) return send(413, { error: 'Body too large' })
      }
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        return send(400, { error: 'Invalid JSON' })
      }
      const invalid = validateJob(body)
      if (invalid) return send(400, { error: invalid })

      const force = url.searchParams.get('force') === '1'
      const existing = await statusOf(body.key)
      if (existing && !force && existing.state !== 'failed') return send(200, existing)
      if (existing && ['queued', 'aligning'].includes(existing.state)) return send(409, { error: 'Job is already running' })

      jobs.set(body.key, { key: body.key, state: 'queued', progress: 0, error: null, queuedAt: Date.now(), startedAt: null, finishedAt: null, pausedMs: 0, job: body })
      queue.push(body.key)
      log(`[${body.key}] queued`)
      pump()
      return send(202, await statusOf(body.key))
    }

    if (req.method === 'GET' && url.pathname === '/jobs') {
      return send(200, listJobs())
    }

    const jobMatch = /^\/jobs\/([a-f0-9]{16,128})$/.exec(url.pathname)
    if (req.method === 'GET' && jobMatch) {
      const status = await statusOf(jobMatch[1])
      return status ? send(200, status) : send(404, { error: 'Unknown job' })
    }

    send(404, { error: 'Not found' })
  } catch (error) {
    log('request failed', error)
    send(500, { error: error.message })
  }
})

server.listen(PORT, () => log(`bookfire-aligner ${ALIGNER_VERSION} listening on ${PORT}`))
