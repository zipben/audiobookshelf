const { Request, Response, NextFunction } = require('express')
const Path = require('path')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')
const SocketAuthority = require('../SocketAuthority')
const Database = require('../Database')
const Watcher = require('../Watcher')

const { filePathToPOSIX } = require('../utils/fileUtils')
const { moveLibraryItemToFolder } = require('../utils/moveLibraryItem')
const LibraryItemScanner = require('../scanner/LibraryItemScanner')
const CoverManager = require('../managers/CoverManager')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

/**
 * Key used to group duplicates. Titles are compared case-insensitively and
 * ignoring surrounding/repeated whitespace.
 *
 * @param {string} title
 * @returns {string}
 */
function getDuplicateKey(title) {
  if (!title || typeof title !== 'string') return null
  return title.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

/**
 * Pick a path that doesn't exist yet by appending " (merged)", " (merged 2)", ... before the extension
 *
 * @param {string} dir
 * @param {string} filename
 * @returns {Promise<string>}
 */
async function getAvailablePath(dir, filename) {
  const ext = Path.extname(filename)
  const base = Path.basename(filename, ext)
  let candidate = Path.posix.join(dir, filename)
  let n = 1
  while (await fs.pathExists(candidate)) {
    candidate = Path.posix.join(dir, `${base} (merged${n > 1 ? ` ${n}` : ''})${ext}`)
    n++
  }
  return candidate
}

/**
 * @param {string} baseItemId
 * @returns {string} a fresh folder under <metadata>/merge-trash for one merge
 */
function getMergeTrashDir(baseItemId) {
  return Path.posix.join(filePathToPOSIX(global.MetadataPath), 'merge-trash', `${new Date().toISOString().replace(/[:.]/g, '-')}-${baseItemId}`)
}

/**
 * Move a file or folder into the merge trash instead of deleting it
 *
 * @param {string} trashDir
 * @param {string} itemId item the path belonged to, used as a sub folder
 * @param {string} filePath
 */
async function moveToTrash(trashDir, itemId, filePath) {
  if (!filePath || !(await fs.pathExists(filePath))) return
  const dest = await getAvailablePath(Path.posix.join(trashDir, itemId), Path.basename(filePath))
  await fs.ensureDir(Path.dirname(dest))
  await fs.move(filePath, dest)
  Logger.info(`[DuplicatesController] Moved "${filePath}" to merge trash "${dest}"`)
}

/**
 * Remove duplicate items, optionally folded into `baseItem`: their to-read entries are pointed at the
 * base item (if any), they are removed from the database and their files are moved to the merge trash.
 *
 * @param {import('../routers/ApiRouter')} apiRouter
 * @param {import('../models/LibraryItem')|null} baseItem null when every copy is being removed
 * @param {import('../models/LibraryItem')[]} otherItems expanded
 * @param {string} trashDir
 * @returns {Promise<{authorIds: string[], seriesIds: string[]}>} authors and series to check for removal
 */
async function removeDuplicateItems(apiRouter, baseItem, otherItems, trashDir) {
  const basePath = baseItem ? filePathToPOSIX(baseItem.path) : null
  const authorIds = []
  const seriesIds = []
  for (const libraryItem of otherItems) {
    const toReadItems = !baseItem ? [] : await Database.toReadItemModel.findAll({ where: { libraryItemId: libraryItem.id } })
    for (const toReadItem of toReadItems) {
      const alreadyListed = await Database.toReadItemModel.count({ where: { userId: toReadItem.userId, libraryItemId: baseItem.id } })
      if (alreadyListed) await toReadItem.destroy()
      else await toReadItem.update({ libraryItemId: baseItem.id })
    }

    authorIds.push(...(libraryItem.media.authors || []).map((au) => au.id))
    seriesIds.push(...(libraryItem.media.series || []).map((se) => se.id))

    Logger.info(`[DuplicatesController] Removing "${libraryItem.media.title}" (${libraryItem.id})${baseItem ? ` merged into ${baseItem.id}` : ''}`)
    await apiRouter.handleDeleteLibraryItem(libraryItem.id, [libraryItem.media.id], libraryItem.libraryId)
    const itemPath = filePathToPOSIX(libraryItem.path)
    if (basePath && (basePath === itemPath || basePath.startsWith(itemPath + '/'))) {
      Logger.warn(`[DuplicatesController] Not trashing "${itemPath}" because it contains the merged item`)
    } else {
      await moveToTrash(trashDir, libraryItem.id, itemPath)
    }
  }
  return { authorIds, seriesIds }
}

class DuplicatesController {
  constructor() {}

  /**
   * Compact item shape for the duplicates page and merge modal
   *
   * @param {import('../models/LibraryItem')} libraryItem expanded
   * @param {Object<string, string>} libraryNames
   */
  static toDuplicateJSON(libraryItem, libraryNames) {
    const book = libraryItem.media
    return {
      id: libraryItem.id,
      libraryId: libraryItem.libraryId,
      libraryName: libraryNames[libraryItem.libraryId] || '',
      libraryFolderId: libraryItem.libraryFolderId,
      relPath: libraryItem.relPath,
      path: libraryItem.path,
      isFile: libraryItem.isFile,
      isMissing: libraryItem.isMissing,
      addedAt: libraryItem.createdAt?.valueOf?.() || null,
      updatedAt: libraryItem.updatedAt?.valueOf?.() || null,
      size: book.size,
      media: {
        title: book.title,
        subtitle: book.subtitle,
        authors: (book.authors || []).map((au) => au.name),
        narrators: book.narrators || [],
        series: (book.series || []).map((se) => ({ name: se.name, sequence: se.bookSeries?.sequence || null })),
        description: book.description,
        publisher: book.publisher,
        publishedYear: book.publishedYear,
        isbn: book.isbn,
        asin: book.asin,
        language: book.language,
        genres: book.genres || [],
        tags: book.tags || [],
        hasCover: !!book.coverPath,
        duration: book.duration || 0,
        numAudioFiles: book.includedAudioFiles?.length || 0,
        ebookFormat: book.ebookFile?.ebookFormat || null,
        ebookFilename: book.ebookFile?.metadata?.filename || null
      }
    }
  }

  /**
   * GET: /api/duplicates
   * Groups of book library items (across all book libraries) whose titles match case-insensitively.
   * Audiobooks (items with audio files) and ebooks (items without) are never grouped together.
   *
   * Query: ?includeAuthor=1 also requires the same set of authors (case-insensitive)
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getDuplicates(req, res) {
    const includeAuthor = req.query.includeAuthor === '1' || req.query.includeAuthor === 'true'

    const libraryItems = await Database.libraryItemModel.findAll({
      where: { mediaType: 'book' },
      attributes: ['id', 'mediaType'],
      include: {
        model: Database.bookModel,
        attributes: ['title', [Database.sequelize.literal('json_array_length(`book`.`audioFiles`)'), 'numAudioFiles']]
      }
    })

    // Group by kind + title first; this is cheap and narrows down which items need authors loaded
    const groupsByKey = {}
    for (const li of libraryItems) {
      const title = getDuplicateKey(li.media?.title)
      if (!title) continue
      const kind = li.media.get('numAudioFiles') > 0 ? 'audiobook' : 'ebook'
      const key = `${kind}:${title}`
      if (!groupsByKey[key]) groupsByKey[key] = { key, kind, title, ids: [] }
      groupsByKey[key].ids.push(li.id)
    }
    let candidateGroups = Object.values(groupsByKey).filter((group) => group.ids.length > 1)
    if (!candidateGroups.length) {
      return res.json({ groups: [] })
    }

    const libraries = await Database.libraryModel.findAll({ attributes: ['id', 'name'] })
    const libraryNames = {}
    libraries.forEach((lib) => (libraryNames[lib.id] = lib.name))

    const expandedItems = await Database.libraryItemModel.findAllExpandedWhere({
      id: candidateGroups.flatMap((group) => group.ids)
    })
    const expandedById = {}
    expandedItems.forEach((li) => (expandedById[li.id] = li))

    if (includeAuthor) {
      // Split each title group by its set of authors
      candidateGroups = candidateGroups.flatMap((group) => {
        const byAuthor = {}
        for (const id of group.ids) {
          const li = expandedById[id]
          if (!li) continue
          const authorKey = [...new Set((li.media.authors || []).map((au) => getDuplicateKey(au.name)).filter(Boolean))].sort().join('|')
          if (!byAuthor[authorKey]) byAuthor[authorKey] = { ...group, key: `${group.key}:${authorKey}`, ids: [] }
          byAuthor[authorKey].ids.push(id)
        }
        return Object.values(byAuthor).filter((g) => g.ids.length > 1)
      })
    }

    const groups = candidateGroups
      .map((group) => ({
        key: group.key,
        kind: group.kind,
        title: group.title,
        items: group.ids
          .map((id) => expandedById[id])
          .filter(Boolean)
          .map((li) => DuplicatesController.toDuplicateJSON(li, libraryNames))
      }))
      .filter((group) => group.items.length > 1)
      .sort((a, b) => a.title.localeCompare(b.title) || a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key))

    res.json({ groups })
  }

  /**
   * POST: /api/duplicates/merge
   * Consolidate several duplicate book items into one.
   *
   * The item supplying the audio files (or the ebook, when no audio is kept) is the base and
   * keeps its id, progress and folder. The chosen ebook and cover are brought into it, the
   * chosen metadata is applied, and it is moved to the chosen library. Every other item is
   * removed and its files (plus any base files that were not chosen) are moved to
   * <metadata>/merge-trash rather than deleted.
   *
   * Body: {
   *   libraryItemIds: string[],
   *   audioItemId: string|null, ebookItemId: string|null, coverItemId: string|null,
   *   metadata: { title, subtitle, authors: string[], narrators: string[], series: {name,sequence}[],
   *               description, publisher, publishedYear, isbn, asin, language, genres: string[], tags: string[] },
   *   libraryId: string, libraryFolderId?: string
   * }
   *
   * @this {import('../routers/ApiRouter')}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async merge(req, res) {
    const { libraryItemIds, audioItemId, ebookItemId, coverItemId, metadata, libraryId: targetLibraryId, libraryFolderId } = req.body || {}

    if (!Array.isArray(libraryItemIds) || new Set(libraryItemIds).size < 2) {
      return res.status(400).send('At least two libraryItemIds are required')
    }
    if (!metadata || typeof metadata !== 'object' || !metadata.title?.trim()) {
      return res.status(400).send('Merged metadata with a title is required')
    }
    if (!audioItemId && !ebookItemId) {
      return res.status(400).send('The merged item needs audio files or an ebook')
    }
    for (const id of [audioItemId, ebookItemId, coverItemId]) {
      if (id && !libraryItemIds.includes(id)) {
        return res.status(400).send('Source items must be part of the merge')
      }
    }

    const libraryItems = await Database.libraryItemModel.findAllExpandedWhere({ id: libraryItemIds })
    if (libraryItems.length !== new Set(libraryItemIds).size) {
      return res.status(404).send('One or more library items not found')
    }
    if (libraryItems.some((li) => li.mediaType !== 'book')) {
      return res.status(400).send('Only book items can be merged')
    }
    const itemsById = {}
    libraryItems.forEach((li) => (itemsById[li.id] = li))

    const audioItem = audioItemId ? itemsById[audioItemId] : null
    const ebookItem = ebookItemId ? itemsById[ebookItemId] : null
    const coverItem = coverItemId ? itemsById[coverItemId] : null
    if (audioItem && !audioItem.media.audioFiles?.length) {
      return res.status(400).send('Selected audio item has no audio files')
    }
    if (ebookItem && !ebookItem.media.ebookFile) {
      return res.status(400).send('Selected ebook item has no ebook')
    }

    const baseItem = audioItem || ebookItem
    if (baseItem.isFile && ebookItem && ebookItem !== baseItem) {
      return res.status(400).send(`"${baseItem.relPath}" is a single file at the library root, so the ebook can't be moved into it`)
    }

    const targetLibrary = await Database.libraryModel.findByPk(targetLibraryId, { include: Database.libraryFolderModel })
    if (!targetLibrary) {
      return res.status(404).send('Target library not found')
    }
    if (targetLibrary.mediaType !== 'book') {
      return res.status(400).send('Target library must be a book library')
    }
    const targetFolders = targetLibrary.libraryFolders || []
    const targetFolder = libraryFolderId ? targetFolders.find((f) => f.id === libraryFolderId) : targetFolders.find((f) => f.id === baseItem.libraryFolderId) || targetFolders[0]
    if (!targetFolder) {
      return res.status(404).send('Target library folder not found')
    }

    const affectedLibraryIds = new Set(libraryItems.map((li) => li.libraryId))
    affectedLibraryIds.add(targetLibrary.id)

    // 1. Put the base item in the chosen library first so everything else lands in its final folder
    const movedAuthorIds = []
    const movedSeriesIds = []
    if (baseItem.libraryId !== targetLibrary.id) {
      const moveResult = await moveLibraryItemToFolder(baseItem, targetLibrary, targetFolder)
      if (!moveResult.success) {
        return res.status(500).send(`Failed to move merged item to library: ${moveResult.error}`)
      }
      movedAuthorIds.push(...moveResult.oldAuthorIds)
      movedSeriesIds.push(...moveResult.oldSeriesIds)
    }

    const basePath = filePathToPOSIX(baseItem.path)
    const otherItems = libraryItems.filter((li) => li !== baseItem)
    const trashDir = getMergeTrashDir(baseItem.id)
    const ignoredDirs = [basePath, ...otherItems.map((li) => filePathToPOSIX(li.path))]
    ignoredDirs.forEach((dir) => Watcher.addIgnoreDir(dir))

    try {
      // 2. Cover - copy it into the base item's cover location before its source item is removed
      let mergedCoverPath = null
      if (coverItem && coverItem !== baseItem && coverItem.media.coverPath) {
        const coverResult = await CoverManager.validateCoverPath(coverItem.media.coverPath, baseItem)
        if (coverResult.error) {
          Logger.warn(`[DuplicatesController] Could not use cover from "${coverItem.id}": ${coverResult.error}`)
        } else {
          mergedCoverPath = coverResult.cover
        }
      }

      // 3. Ebook - swap the base item's ebook for the chosen one (or drop it)
      let mergedEbookPath = null
      if (ebookItem !== baseItem) {
        if (baseItem.media.ebookFile?.metadata?.path) {
          await moveToTrash(trashDir, baseItem.id, baseItem.media.ebookFile.metadata.path)
        }
        if (ebookItem) {
          const sourcePath = ebookItem.media.ebookFile.metadata.path
          mergedEbookPath = await getAvailablePath(basePath, Path.basename(sourcePath))
          await fs.move(sourcePath, mergedEbookPath)
        }
      }

      // 4. Audio - only happens when the ebook item is the base and no audio was chosen
      if (!audioItem && baseItem.media.audioFiles?.length) {
        for (const audioFile of baseItem.media.audioFiles) {
          await moveToTrash(trashDir, baseItem.id, audioFile.metadata?.path)
        }
      }

      // 5. Remove the other items, keeping to-read entries by pointing them at the base item
      const { authorIds, seriesIds } = await removeDuplicateItems(this, baseItem, otherItems, trashDir)
      authorIds.push(...movedAuthorIds)
      seriesIds.push(...movedSeriesIds)

      // 6. Rescan so the base item picks up its new file set
      if (!baseItem.isFile) {
        await LibraryItemScanner.scanLibraryItem(baseItem.id)
      }

      // 7. Apply chosen ebook, cover and metadata
      const mergedItem = await Database.libraryItemModel.getExpandedById(baseItem.id)
      const book = mergedItem.media

      if (mergedEbookPath && filePathToPOSIX(book.ebookFile?.metadata?.path || '') !== mergedEbookPath) {
        const libraryFiles = mergedItem.getLibraryFiles()
        const ebookLibraryFile = libraryFiles.find((lf) => lf.isEBookFile && filePathToPOSIX(lf.metadata.path) === mergedEbookPath)
        if (ebookLibraryFile) {
          const ebookFile = ebookLibraryFile.toJSON()
          delete ebookFile.isSupplementary
          delete ebookFile.fileType
          ebookFile.ebookFormat = ebookLibraryFile.metadata.format
          book.ebookFile = ebookFile
          book.changed('ebookFile', true)

          const ebookInos = libraryFiles.filter((lf) => lf.isEBookFile).map((lf) => lf.ino)
          mergedItem.libraryFiles = mergedItem.libraryFiles.map((lf) => {
            if (ebookInos.includes(lf.ino)) lf.isSupplementary = lf.ino !== ebookFile.ino
            return lf
          })
          mergedItem.changed('libraryFiles', true)
        }
      }
      if (mergedCoverPath) {
        book.coverPath = mergedCoverPath
      }
      await book.save()

      const mediaPayload = {
        metadata: {
          title: metadata.title.trim(),
          subtitle: metadata.subtitle || null,
          description: metadata.description || null,
          publisher: metadata.publisher || null,
          publishedYear: metadata.publishedYear || null,
          isbn: metadata.isbn || null,
          asin: metadata.asin || null,
          language: metadata.language || null,
          narrators: Array.isArray(metadata.narrators) ? metadata.narrators : undefined,
          genres: Array.isArray(metadata.genres) ? metadata.genres : undefined
        },
        tags: Array.isArray(metadata.tags) ? metadata.tags : undefined
      }
      await book.updateFromRequest(mediaPayload)

      if (Array.isArray(metadata.series)) {
        const seriesUpdateData = await book.updateSeriesFromRequest(
          metadata.series.filter((se) => se?.name),
          mergedItem.libraryId
        )
        if (seriesUpdateData?.seriesRemoved.length) seriesIds.push(...seriesUpdateData.seriesRemoved.map((se) => se.id))
        seriesUpdateData?.seriesAdded.forEach((se) => Database.addSeriesToFilterData(mergedItem.libraryId, se.name, se.id))
      }
      if (Array.isArray(metadata.authors)) {
        const authorNames = metadata.authors.map((name) => (typeof name === 'string' ? name.trim() : null)).filter(Boolean)
        const authorUpdateData = await book.updateAuthorsFromRequest(authorNames, mergedItem.libraryId)
        if (authorUpdateData?.authorsRemoved.length) authorIds.push(...authorUpdateData.authorsRemoved.map((au) => au.id))
        authorUpdateData?.authorsAdded.forEach((au) => Database.addAuthorToFilterData(mergedItem.libraryId, au.name, au.id))
      }

      mergedItem.isMissing = !book.hasMediaFiles
      mergedItem.changed('updatedAt', true)
      await mergedItem.save()
      await mergedItem.saveMetadataFile()

      if (seriesIds.length) await this.checkRemoveEmptySeries([...new Set(seriesIds)])
      if (authorIds.length) await this.checkRemoveAuthorsWithNoBooks([...new Set(authorIds)])

      for (const libraryId of affectedLibraryIds) {
        await Database.resetLibraryIssuesFilterData(libraryId)
      }

      const updatedItem = await Database.libraryItemModel.getExpandedById(baseItem.id)
      SocketAuthority.libraryItemEmitter('item_updated', updatedItem)

      Logger.info(`[DuplicatesController] Merged ${libraryItems.length} items into "${book.title}" (${baseItem.id})`)
      res.json({
        libraryItemId: baseItem.id,
        trashPath: (await fs.pathExists(trashDir)) ? trashDir : null
      })
    } catch (error) {
      Logger.error(`[DuplicatesController] Merge into "${baseItem.id}" failed`, error)
      res.status(500).send(`Merge failed part way: ${error.message}. Check ${trashDir} for moved files and rescan the library.`)
    } finally {
      ignoredDirs.forEach((dir) => Watcher.removeIgnoreDir(dir))
    }
  }

  /**
   * POST: /api/duplicates/keep
   * Keep one duplicate exactly as it is and remove the others (files go to the merge trash)
   *
   * Body: { keepItemId: string, libraryItemIds: string[] }
   *
   * @this {import('../routers/ApiRouter')}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async keep(req, res) {
    const { keepItemId, libraryItemIds } = req.body || {}
    if (!keepItemId || !Array.isArray(libraryItemIds) || !libraryItemIds.includes(keepItemId) || new Set(libraryItemIds).size < 2) {
      return res.status(400).send('keepItemId and at least one other libraryItemId are required')
    }

    const libraryItems = await Database.libraryItemModel.findAllExpandedWhere({ id: libraryItemIds })
    if (libraryItems.length !== new Set(libraryItemIds).size) {
      return res.status(404).send('One or more library items not found')
    }
    if (libraryItems.some((li) => li.mediaType !== 'book')) {
      return res.status(400).send('Only book items can be merged')
    }

    const keptItem = libraryItems.find((li) => li.id === keepItemId)
    const otherItems = libraryItems.filter((li) => li !== keptItem)
    const trashDir = getMergeTrashDir(keptItem.id)
    const ignoredDirs = otherItems.map((li) => filePathToPOSIX(li.path))
    ignoredDirs.forEach((dir) => Watcher.addIgnoreDir(dir))

    try {
      const { authorIds, seriesIds } = await removeDuplicateItems(this, keptItem, otherItems, trashDir)
      if (seriesIds.length) await this.checkRemoveEmptySeries([...new Set(seriesIds)])
      if (authorIds.length) await this.checkRemoveAuthorsWithNoBooks([...new Set(authorIds)])
      for (const libraryId of new Set(libraryItems.map((li) => li.libraryId))) {
        await Database.resetLibraryIssuesFilterData(libraryId)
      }

      Logger.info(`[DuplicatesController] Kept "${keptItem.media.title}" (${keptItem.id}) and removed ${otherItems.length} duplicate(s)`)
      res.json({
        libraryItemId: keptItem.id,
        trashPath: (await fs.pathExists(trashDir)) ? trashDir : null
      })
    } catch (error) {
      Logger.error(`[DuplicatesController] Keeping "${keptItem.id}" failed`, error)
      res.status(500).send(`Removing duplicates failed part way: ${error.message}. Check ${trashDir} for moved files.`)
    } finally {
      ignoredDirs.forEach((dir) => Watcher.removeIgnoreDir(dir))
    }
  }

  /**
   * POST: /api/duplicates/delete (also POST: /api/nerd-tinder/delete)
   * Remove the given books entirely (files go to the merge trash)
   *
   * Body: { libraryItemIds: string[] }
   *
   * @this {import('../routers/ApiRouter')}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async deleteAll(req, res) {
    const { libraryItemIds } = req.body || {}
    if (!Array.isArray(libraryItemIds) || !libraryItemIds.length) {
      return res.status(400).send('libraryItemIds are required')
    }

    const libraryItems = await Database.libraryItemModel.findAllExpandedWhere({ id: libraryItemIds })
    if (libraryItems.length !== new Set(libraryItemIds).size) {
      return res.status(404).send('One or more library items not found')
    }
    if (libraryItems.some((li) => li.mediaType !== 'book')) {
      return res.status(400).send('Only book items can be deleted here')
    }

    const trashDir = getMergeTrashDir(`deleted-${libraryItems[0].id}`)
    const ignoredDirs = libraryItems.map((li) => filePathToPOSIX(li.path))
    ignoredDirs.forEach((dir) => Watcher.addIgnoreDir(dir))

    try {
      const { authorIds, seriesIds } = await removeDuplicateItems(this, null, libraryItems, trashDir)
      if (seriesIds.length) await this.checkRemoveEmptySeries([...new Set(seriesIds)])
      if (authorIds.length) await this.checkRemoveAuthorsWithNoBooks([...new Set(authorIds)])
      for (const libraryId of new Set(libraryItems.map((li) => li.libraryId))) {
        await Database.resetLibraryIssuesFilterData(libraryId)
      }

      Logger.info(`[DuplicatesController] Deleted ${libraryItems.length} item(s) to merge trash "${trashDir}"`)
      res.json({
        deletedCount: libraryItems.length,
        trashPath: (await fs.pathExists(trashDir)) ? trashDir : null
      })
    } catch (error) {
      Logger.error(`[DuplicatesController] Deleting duplicates failed`, error)
      res.status(500).send(`Deleting duplicates failed part way: ${error.message}. Check ${trashDir} for moved files.`)
    } finally {
      ignoredDirs.forEach((dir) => Watcher.removeIgnoreDir(dir))
    }
  }

  /**
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  middleware(req, res, next) {
    if (!req.user.isAdminOrUp) {
      Logger.warn(`[DuplicatesController] Non-admin user "${req.user.username}" attempted to access duplicates`)
      return res.sendStatus(403)
    }
    next()
  }
}
module.exports = new DuplicatesController()
