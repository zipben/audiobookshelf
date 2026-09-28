const Path = require('path')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')
const SocketAuthority = require('../SocketAuthority')
const Database = require('../Database')
const Watcher = require('../Watcher')
const { filePathToPOSIX } = require('./fileUtils')
const libraryItemsBookFilters = require('./queries/libraryItemsBookFilters')

/**
 * Rewrite an absolute path that lives under `oldBase` so it lives under `newBase` instead.
 * Returns the original path unchanged if it is not within `oldBase`.
 *
 * @param {string} p absolute path (POSIX)
 * @param {string} oldBase absolute base path being moved from (POSIX, no trailing slash)
 * @param {string} newBase absolute base path being moved to (POSIX, no trailing slash)
 * @returns {string}
 */
function rewritePathBase(p, oldBase, newBase) {
  if (!p) return p
  const posix = filePathToPOSIX(p)
  if (posix === oldBase) return newBase
  if (posix.startsWith(oldBase + '/')) {
    return newBase + posix.slice(oldBase.length)
  }
  return p
}

/**
 * Authors and series belong to a library, so a book moved to another library has to be linked
 * to the target library's author and series records (created if missing). The link rows are
 * re-pointed rather than recreated so author order and series sequence are kept.
 *
 * @param {import('../models/Book')} book expanded with authors and series
 * @param {string} targetLibraryId
 * @returns {Promise<{oldAuthorIds: string[], oldSeriesIds: string[]}>} records the book no longer uses
 */
async function relinkAuthorsAndSeries(book, targetLibraryId) {
  const oldAuthorIds = []
  const oldSeriesIds = []

  for (const author of book.authors || []) {
    if (author.libraryId === targetLibraryId) continue
    const { author: targetAuthor } = await Database.authorModel.findOrCreateByNameAndLibrary(author.name, targetLibraryId)
    await Database.bookAuthorModel.update({ authorId: targetAuthor.id }, { where: { bookId: book.id, authorId: author.id } })
    Database.addAuthorToFilterData(targetLibraryId, targetAuthor.name, targetAuthor.id)
    oldAuthorIds.push(author.id)
  }

  for (const series of book.series || []) {
    if (series.libraryId === targetLibraryId) continue
    const targetSeries = await Database.seriesModel.findOrCreateByNameAndLibrary(series.name, targetLibraryId)
    await Database.bookSeriesModel.update({ seriesId: targetSeries.id }, { where: { bookId: book.id, seriesId: series.id } })
    Database.addSeriesToFilterData(targetLibraryId, targetSeries.name, targetSeries.id)
    oldSeriesIds.push(series.id)
  }

  return { oldAuthorIds, oldSeriesIds }
}

/**
 * Move a book library item into a folder of another library, moving its files on disk and
 * rewriting the stored absolute paths. The item id, media and user progress are preserved.
 *
 * @param {import('../models/LibraryItem')} libraryItem expanded library item
 * @param {import('../models/Library')} targetLibrary
 * @param {import('../models/LibraryFolder')} targetFolder
 * Callers should pass `oldAuthorIds` / `oldSeriesIds` from the result to the ApiRouter's
 * checkRemoveAuthorsWithNoBooks / checkRemoveEmptySeries so emptied records are cleaned up.
 *
 * @returns {Promise<{success: boolean, error: string|null, oldAuthorIds?: string[], oldSeriesIds?: string[]}>}
 */
async function moveLibraryItemToFolder(libraryItem, targetLibrary, targetFolder) {
  if (libraryItem.mediaType !== 'book') {
    return { success: false, error: 'Only book items can be moved' }
  }
  if (libraryItem.libraryId === targetLibrary.id) {
    return { success: false, error: 'Item is already in the target library' }
  }

  const sourceFolder = await Database.libraryFolderModel.findByPk(libraryItem.libraryFolderId)
  if (!sourceFolder) {
    return { success: false, error: 'Source library folder not found' }
  }

  const oldItemPath = filePathToPOSIX(libraryItem.path)
  // Keep the same relative path within the new library folder
  const newItemPath = filePathToPOSIX(Path.join(filePathToPOSIX(targetFolder.path), libraryItem.relPath))

  if (newItemPath === oldItemPath) {
    return { success: false, error: 'Source and destination paths are the same' }
  }

  // Refuse to overwrite an existing destination
  if (await fs.pathExists(newItemPath)) {
    return { success: false, error: `Destination already exists: ${libraryItem.relPath}` }
  }

  // Prevent the watcher from reacting to the file move on either side
  Watcher.addIgnoreDir(oldItemPath)
  Watcher.addIgnoreDir(newItemPath)

  try {
    await fs.ensureDir(Path.dirname(newItemPath))
    await fs.move(oldItemPath, newItemPath, { overwrite: false })
  } catch (error) {
    Logger.error(`[moveLibraryItem] Failed to move item files from "${oldItemPath}" to "${newItemPath}"`, error)
    Watcher.removeIgnoreDir(oldItemPath)
    Watcher.removeIgnoreDir(newItemPath)
    return { success: false, error: 'Failed to move files on disk' }
  }

  try {
    // Rewrite absolute paths and reassign library/folder on the library item
    libraryItem.path = newItemPath
    libraryItem.libraryId = targetLibrary.id
    libraryItem.libraryFolderId = targetFolder.id
    if (Array.isArray(libraryItem.libraryFiles)) {
      libraryItem.libraryFiles = libraryItem.libraryFiles.map((lf) => {
        if (lf.metadata?.path) lf.metadata.path = rewritePathBase(lf.metadata.path, oldItemPath, newItemPath)
        return lf
      })
      libraryItem.changed('libraryFiles', true)
    }
    await libraryItem.save()

    // Rewrite absolute paths stored on the book media (cover, audio files, ebook file)
    const book = libraryItem.media
    let bookChanged = false
    if (book.coverPath && filePathToPOSIX(book.coverPath).startsWith(oldItemPath)) {
      book.coverPath = rewritePathBase(book.coverPath, oldItemPath, newItemPath)
      bookChanged = true
    }
    if (Array.isArray(book.audioFiles) && book.audioFiles.length) {
      book.audioFiles = book.audioFiles.map((af) => {
        if (af.metadata?.path) af.metadata.path = rewritePathBase(af.metadata.path, oldItemPath, newItemPath)
        return af
      })
      book.changed('audioFiles', true)
      bookChanged = true
    }
    if (book.ebookFile?.metadata?.path) {
      book.ebookFile.metadata.path = rewritePathBase(book.ebookFile.metadata.path, oldItemPath, newItemPath)
      book.changed('ebookFile', true)
      bookChanged = true
    }
    if (bookChanged) {
      await book.save()
    }

    const { oldAuthorIds, oldSeriesIds } = await relinkAuthorsAndSeries(book, targetLibrary.id)

    // Library item counts are cached per query and only cleared when a book is created or
    // destroyed, so without this the old library keeps counting the moved book
    libraryItemsBookFilters.clearCountCache('move')

    Logger.info(`[moveLibraryItem] Moved library item "${book.title}" (${libraryItem.id}) to library "${targetLibrary.name}" at "${newItemPath}"`)
    SocketAuthority.libraryItemEmitter('item_updated', await Database.libraryItemModel.getExpandedById(libraryItem.id))
    return { success: true, error: null, oldAuthorIds, oldSeriesIds }
  } catch (error) {
    // Files were already moved - the DB is now out of sync with disk for this item.
    Logger.error(`[moveLibraryItem] Moved files for "${libraryItem.id}" but failed to update database. Item may need a re-scan.`, error)
    return { success: false, error: 'Files moved but database update failed - a library scan may be required' }
  } finally {
    Watcher.removeIgnoreDir(oldItemPath)
    Watcher.removeIgnoreDir(newItemPath)
  }
}

module.exports = {
  rewritePathBase,
  relinkAuthorsAndSeries,
  moveLibraryItemToFolder
}
