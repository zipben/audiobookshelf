const Path = require('path')
const { execFile } = require('child_process')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')

// kepubify binary (bundled in the Docker image at /usr/local/bin/kepubify)
const KEPUBIFY_PATH = process.env.KEPUBIFY_PATH || 'kepubify'
const CONVERT_TIMEOUT_MS = 5 * 60 * 1000

// Conversions in progress, keyed by cache filename, so concurrent requests share one run
const inProgress = new Map()

function getCacheDir() {
  return Path.join(global.MetadataPath, 'cache', 'kepub')
}

/**
 * Cache key changes whenever the source epub changes (ino, size or mtime)
 *
 * @param {string} libraryItemId
 * @param {{ ino: string, metadata: { size: number, mtimeMs: number } }} ebookFile
 */
function getCacheFilename(libraryItemId, ebookFile) {
  const size = ebookFile.metadata?.size || 0
  const mtime = Math.floor(ebookFile.metadata?.mtimeMs || 0)
  return `${libraryItemId}-${ebookFile.ino}-${size}-${mtime}.kepub.epub`
}

function runKepubify(inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    execFile(KEPUBIFY_PATH, ['-o', outputPath, '--', inputPath], { timeout: CONVERT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.message = `kepubify failed: ${error.message}\n${stderr || stdout || ''}`.trim()
        return reject(error)
      }
      resolve()
    })
  })
}

async function convert(libraryItemId, ebookFile) {
  const cacheDir = getCacheDir()
  const cacheFilename = getCacheFilename(libraryItemId, ebookFile)
  const cachePath = Path.join(cacheDir, cacheFilename)

  if (await fs.pathExists(cachePath)) {
    Logger.debug(`[kepubify] Using cached kepub "${cachePath}"`)
    return cachePath
  }

  await fs.ensureDir(cacheDir)

  // Drop stale conversions of this item (source file changed)
  const existing = await fs.readdir(cacheDir).catch(() => [])
  for (const name of existing) {
    if (name.startsWith(`${libraryItemId}-`) && name !== cacheFilename) {
      await fs.remove(Path.join(cacheDir, name)).catch(() => {})
    }
  }

  // kepubify treats a non-existent -o path as the output filename; write to a temp name then rename
  const tmpPath = Path.join(cacheDir, `.tmp-${Date.now()}-${process.pid}-${cacheFilename}`)
  try {
    Logger.info(`[kepubify] Converting "${ebookFile.metadata.path}"`)
    await runKepubify(ebookFile.metadata.path, tmpPath)
    if (!(await fs.pathExists(tmpPath))) throw new Error('kepubify produced no output file')
    await fs.move(tmpPath, cachePath, { overwrite: true })
  } catch (error) {
    await fs.remove(tmpPath).catch(() => {})
    throw error
  }
  return cachePath
}

/**
 * Convert an epub ebook file to a Kobo kepub, cached under metadata/cache/kepub
 *
 * @param {string} libraryItemId
 * @param {import('../objects/files/EBookFile')|Object} ebookFile
 * @returns {Promise<string>} path to the converted .kepub.epub
 */
module.exports.getKepub = (libraryItemId, ebookFile) => {
  const key = getCacheFilename(libraryItemId, ebookFile)
  if (inProgress.has(key)) return inProgress.get(key)
  const promise = convert(libraryItemId, ebookFile).finally(() => inProgress.delete(key))
  inProgress.set(key, promise)
  return promise
}

module.exports.getCacheFilename = getCacheFilename
