const Logger = require('../Logger')
const Database = require('../Database')

/**
 * @typedef RequestWithUser
 * @property {import('../models/User')} user
 *
 * @typedef {import('express').Request & RequestWithUser} ToReadControllerRequest
 * @typedef {import('express').Response} Response
 */

class ToReadController {
  /**
   * GET: /api/to-read
   * Get the current user's to-read list, expanded for display.
   *
   * The list is private to the user, so unlike the wishlist there is no
   * admin-sees-everything branch here.
   *
   * @param {ToReadControllerRequest} req
   * @param {Response} res
   */
  static async getToReadItems(req, res) {
    try {
      const toReadItems = await Database.toReadItemModel.findAll({
        where: { userId: req.user.id },
        order: [['createdAt', 'DESC']]
      })
      if (!toReadItems.length) return res.json({ toReadItems: [] })

      const libraryItems = await Database.libraryItemModel.findAllExpandedWhere({
        id: toReadItems.map((toReadItem) => toReadItem.libraryItemId)
      })

      // Keep the list in added order and drop anything the user has since lost
      // access to, e.g. a library removed from their permissions
      const items = []
      for (const toReadItem of toReadItems) {
        const libraryItem = libraryItems.find((li) => li.id === toReadItem.libraryItemId)
        if (!libraryItem) continue
        if (!req.user.checkCanAccessLibraryItem(libraryItem)) continue

        items.push({
          id: toReadItem.id,
          libraryItemId: toReadItem.libraryItemId,
          addedAt: toReadItem.createdAt,
          libraryItem: libraryItem.toOldJSONMinified()
        })
      }

      res.json({ toReadItems: items })
    } catch (error) {
      Logger.error(`[ToReadController] Failed to get to-read list for user ${req.user.id}`, error)
      res.status(500).json({ error: 'Failed to get to-read list' })
    }
  }

  /**
   * GET: /api/to-read/ids
   * Just the library item ids on the current user's list.
   *
   * The client keeps these in a store so every book card and item page can show
   * add or remove without expanding the whole list.
   *
   * @param {ToReadControllerRequest} req
   * @param {Response} res
   */
  static async getToReadItemIds(req, res) {
    try {
      const libraryItemIds = await Database.toReadItemModel.getLibraryItemIdsForUser(req.user.id)
      res.json({ libraryItemIds })
    } catch (error) {
      Logger.error(`[ToReadController] Failed to get to-read ids for user ${req.user.id}`, error)
      res.status(500).json({ error: 'Failed to get to-read list' })
    }
  }

  /**
   * POST: /api/to-read
   * Add a library item to the current user's list. Adding twice is a no-op.
   *
   * @param {ToReadControllerRequest} req
   * @param {Response} res
   */
  static async addToReadItem(req, res) {
    const libraryItemId = req.body?.libraryItemId
    if (!libraryItemId || typeof libraryItemId !== 'string') {
      return res.status(400).json({ error: 'Invalid request. libraryItemId must be a string' })
    }

    try {
      const libraryItem = await Database.libraryItemModel.getExpandedById(libraryItemId)
      if (!libraryItem) return res.status(404).json({ error: 'Library item not found' })
      if (!req.user.checkCanAccessLibraryItem(libraryItem)) return res.sendStatus(403)
      if (libraryItem.isPodcast) {
        return res.status(400).json({ error: 'Podcasts cannot be added to the to-read list' })
      }

      const [toReadItem] = await Database.toReadItemModel.findOrCreate({
        where: { userId: req.user.id, libraryItemId }
      })

      res.json({
        toReadItem: {
          id: toReadItem.id,
          libraryItemId: toReadItem.libraryItemId,
          addedAt: toReadItem.createdAt,
          libraryItem: libraryItem.toOldJSONMinified()
        }
      })
    } catch (error) {
      Logger.error(`[ToReadController] Failed to add ${libraryItemId} to to-read list for user ${req.user.id}`, error)
      res.status(500).json({ error: 'Failed to add to to-read list' })
    }
  }

  /**
   * POST: /api/to-read/collection/:collectionId
   * Add every book in a collection to the current user's list.
   *
   * Mirrors the create-playlist-from-collection endpoint, including using the
   * collection's own user-aware expansion so restricted books are left out.
   * The collection itself is not touched: it is shared and library-scoped,
   * while the to-read list is private, so this copies rather than moves.
   *
   * @param {ToReadControllerRequest} req
   * @param {Response} res
   */
  static async addCollectionToReadItems(req, res) {
    const collection = await Database.collectionModel.findByPk(req.params.collectionId)
    if (!collection) {
      return res.status(404).json({ error: 'Collection not found' })
    }
    if (!req.user.checkCanAccessLibrary(collection.libraryId)) {
      Logger.warn(`[ToReadController] User "${req.user.username}" attempted to use collection ${collection.id} in inaccessible library ${collection.libraryId}`)
      return res.status(404).json({ error: 'Collection not found' })
    }

    try {
      const collectionExpanded = await collection.getOldJsonExpanded(req.user)
      if (!collectionExpanded) {
        // Happens when the user can access none of the books in the collection
        return res.status(404).json({ error: 'Collection not found' })
      }

      const libraryItemIds = collectionExpanded.books.map((libraryItem) => libraryItem.id)
      if (!libraryItemIds.length) {
        return res.status(400).json({ error: 'Collection has no books' })
      }

      // Work out what is new so the response can say how much was actually
      // added rather than silently swallowing the duplicates
      const existing = await Database.toReadItemModel.findAll({
        where: { userId: req.user.id, libraryItemId: libraryItemIds },
        attributes: ['libraryItemId']
      })
      const existingIds = existing.map((toReadItem) => toReadItem.libraryItemId)
      const idsToAdd = libraryItemIds.filter((id) => !existingIds.includes(id))

      if (idsToAdd.length) {
        await Database.toReadItemModel.bulkCreate(
          idsToAdd.map((libraryItemId) => ({ userId: req.user.id, libraryItemId })),
          { ignoreDuplicates: true }
        )
      }

      Logger.info(`[ToReadController] Added ${idsToAdd.length} book(s) from collection "${collection.name}" to to-read list for user ${req.user.username}`)
      res.json({
        added: idsToAdd.length,
        alreadyOnList: existingIds.length,
        total: libraryItemIds.length
      })
    } catch (error) {
      Logger.error(`[ToReadController] Failed to add collection ${req.params.collectionId} to to-read list for user ${req.user.id}`, error)
      res.status(500).json({ error: 'Failed to add collection to to-read list' })
    }
  }

  /**
   * DELETE: /api/to-read/:libraryItemId
   * Remove a library item from the current user's list.
   *
   * Keyed by library item rather than row id so the client can remove straight
   * from a book card without knowing the row.
   *
   * @param {ToReadControllerRequest} req
   * @param {Response} res
   */
  static async removeToReadItem(req, res) {
    try {
      await Database.toReadItemModel.destroy({
        where: { userId: req.user.id, libraryItemId: req.params.libraryItemId }
      })
      res.sendStatus(200)
    } catch (error) {
      Logger.error(`[ToReadController] Failed to remove ${req.params.libraryItemId} from to-read list for user ${req.user.id}`, error)
      res.status(500).json({ error: 'Failed to remove from to-read list' })
    }
  }
}

module.exports = ToReadController
