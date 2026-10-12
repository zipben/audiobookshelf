import { execFile, spawn } from 'node:child_process'
import { createWriteStream, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { Epub, EpubVersionError } from '@storyteller-platform/epub'

import { buildMap } from './anchors.js'

const execFileAsync = promisify(execFile)
// The package's "exports" hide package.json, so read it from where npm installed it
const ALIGN_DIR = fileURLToPath(new URL('../node_modules/@storyteller-platform/align/', import.meta.url))
const ALIGN_PACKAGE = JSON.parse(readFileSync(join(ALIGN_DIR, 'package.json'), 'utf8'))
const ALIGN_BIN = join(ALIGN_DIR, typeof ALIGN_PACKAGE.bin === 'string' ? ALIGN_PACKAGE.bin : (Object.values(ALIGN_PACKAGE.bin ?? {})[0] ?? 'dist/cli/bin.js'))
export const ALIGNER_VERSION = `storyteller-align@${ALIGN_PACKAGE.version}`

// Share of the progress bar given to the speech model pass; alignment and map building get the rest
const EMIT_SHARE = 0.9

/** @type {Set<import('node:child_process').ChildProcess>} */
const activeChildren = new Set()
let childrenPaused = false

/**
 * Freezes (SIGSTOP) or thaws (SIGCONT) every running aligner process and anything it
 * spawned, such as ffmpeg. A child started while paused is frozen as soon as it starts.
 *
 * @param {boolean} paused
 */
export function setChildrenPaused(paused) {
  childrenPaused = paused
  for (const child of activeChildren) signalGroup(child, paused ? 'SIGSTOP' : 'SIGCONT')
}

function signalGroup(child, signal) {
  try {
    // Negative pid: the whole process group, which the child leads because it is detached
    process.kill(-child.pid, signal)
  } catch {
    // Already exited
  }
}

/**
 * @typedef Job
 * @property {string} key content hash chosen by Bookfire; names the output folder
 * @property {string[]} audioFiles absolute paths, in playback order
 * @property {string} epubPath absolute path
 * @property {string} [language] BCP 47 tag
 */

/**
 * Aligns one audiobook with one EPUB and writes <dir>/map.json.
 *
 * @param {Job} job
 * @param {string} dir job folder, e.g. /readalong/<key>
 * @param {(progress: number) => void} onProgress 0..1
 * @returns {Promise<import('./anchors.js').ReadAlongMap>}
 */
export async function runJob(job, dir, onProgress) {
  // emissions/ is kept: the aligner reuses it when a failed or forced job runs again
  for (const name of ['audio', 'map.json', 'report.json', 'log.txt']) {
    await rm(join(dir, name), { recursive: true, force: true })
  }
  await mkdir(dir, { recursive: true })

  // The aligner takes a folder, so build one with only this book's tracks, named in playback order
  const audioDir = join(dir, 'audio')
  await mkdir(audioDir)
  const trackPaths = []
  for (const [i, file] of job.audioFiles.entries()) {
    const link = join(audioDir, `${String(i + 1).padStart(4, '0')}${extname(file).toLowerCase()}`)
    await symlink(file, link)
    trackPaths.push(link)
  }
  const durations = await Promise.all(job.audioFiles.map(probeDuration))
  const totalDuration = durations.reduce((sum, d) => sum + d, 0)

  // The aligned EPUB embeds a copy of the audio, so it is built in the container's scratch space
  // and only its media overlays are kept. (`--out-format gnp` would avoid the copy, but in align
  // 0.2.4 it writes an empty reading order.)
  const scratch = await mkdtemp(join(tmpdir(), 'readalong-'))
  const alignedEpub = join(scratch, 'aligned.epub')
  const overlaysDir = join(scratch, 'overlays')

  const log = createWriteStream(join(dir, 'log.txt'))
  let processedSeconds = 0
  let map
  try {
    const alignerEpub = await epub3Copy(job.epubPath, scratch)
    await run(
      process.execPath,
      [
        ALIGN_BIN,
        '--ctc',
        '--audiobook',
        audioDir,
        '--epub',
        alignerEpub,
        '--emissions',
        join(dir, 'emissions'),
        '--output',
        alignedEpub,
        '--reports',
        join(dir, 'report.json'),
        // Text fragments point into the original EPUB's own markup, so the reader's CFIs line up
        '--text-ref',
        'text-fragment',
        '--drop-unread',
        '--language',
        job.language || 'en-US',
        '--log-level',
        'info',
        '--no-progress'
      ],
      (line) => {
        log.write(line + '\n')
        // One "audioLength: <seconds>" per audio chunk the speech model finishes
        const m = /^\s*audioLength:\s*([\d.]+)/.exec(line)
        if (m && totalDuration > 0) {
          processedSeconds += Number(m[1])
          onProgress(Math.min(processedSeconds / totalDuration, 1) * EMIT_SHARE)
        }
      }
    )
    onProgress(EMIT_SHARE)

    // unzip reads the zip's directory, so pulling a few KB of SMIL out of the large file is quick
    await execFileAsync('unzip', ['-q', '-o', alignedEpub, '*.smil', '-d', overlaysDir])
    // Positions come from the original EPUB, since that is the file the reader shows
    map = await buildMap({
      overlaysDir,
      reportPath: join(dir, 'report.json'),
      epubPath: job.epubPath,
      trackPaths,
      durations,
      alignerVersion: ALIGNER_VERSION
    })
    await writeFile(join(dir, 'map.json'), JSON.stringify(map))
  } finally {
    log.end()
    await rm(scratch, { recursive: true, force: true })
  }

  // Emissions are only needed to re-run alignment
  await rm(join(dir, 'emissions'), { recursive: true, force: true })
  await rm(audioDir, { recursive: true, force: true })
  onProgress(1)
  return map
}

/**
 * @param {string} file
 * @returns {Promise<number>} seconds
 */
async function probeDuration(file) {
  const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
  const duration = Number(stdout.trim())
  if (!Number.isFinite(duration)) throw new Error(`Could not read duration of ${file}`)
  return duration
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {(line: string) => void} onLine stdout and stderr, line by line
 */
function run(command, args, onLine) {
  return new Promise((resolve, reject) => {
    // detached puts the child in its own process group, so pausing reaches its children too
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    if (child.pid) {
      activeChildren.add(child)
      if (childrenPaused) signalGroup(child, 'SIGSTOP')
    }
    const tail = []
    for (const stream of [child.stdout, child.stderr]) {
      let buffered = ''
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        buffered += chunk
        const lines = buffered.split(/\r?\n|\r/)
        buffered = lines.pop()
        for (const line of lines) {
          onLine(line)
          tail.push(line)
          if (tail.length > 20) tail.shift()
        }
      })
    }
    child.on('error', reject)
    child.on('close', (code) => {
      activeChildren.delete(child)
      if (code === 0) resolve()
      else
        reject(
          new Error(
            `aligner exited with code ${code}: ${tail
              .filter((l) => l.trim())
              .slice(-5)
              .join(' | ')}`
          )
        )
    })
  })
}

/**
 * The aligner only reads EPUB 3. An EPUB 2 file is upgraded into a scratch copy (a nav document is
 * added and the markup re-serialized; spine, file names and text stay the same) and the original
 * is left alone.
 *
 * @param {string} epubPath
 * @param {string} scratch
 * @returns {Promise<string>} path to give the aligner
 */
async function epub3Copy(epubPath, scratch) {
  const epub = await Epub.from(epubPath, { readonly: true }).catch((error) => {
    if (error instanceof EpubVersionError) return null
    throw error
  })
  if (epub) {
    epub.discardAndClose()
    return epubPath
  }
  const outputPath = join(scratch, 'epub3.epub')
  const upgraded = await Epub.upgrade(epubPath, { outputPath })
  await upgraded.saveAndClose()
  return outputPath
}
