const axios = require('axios')
const Logger = require('../Logger')
const Database = require('../Database')

/**
 * @typedef RequestWithUser
 * @property {import('../models/User')} user
 * 
 * @typedef {import('express').Request & RequestWithUser} WishlistControllerRequest
 * @typedef {import('express').Response} Response
 */

/**
 * Normalize a title for loose comparison: lowercase, strip accents, drop a
 * leading article and punctuation.
 */
function normalizeTitle(title) {
  return (title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|a|an) /, '')
}

/** Title variants: full title, plus the main title before a subtitle/series note */
function titleKeys(title) {
  const keys = new Set([normalizeTitle(title)])
  const main = (title || '').split(/:| - | \(|\[/)[0]
  keys.add(normalizeTitle(main))
  keys.delete('')
  return [...keys]
}

/** Name tokens of 3+ letters, so "Clarke, Arthur C." and "Arthur C. Clarke" overlap */
function authorTokens(author) {
  return new Set(
    (author || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length >= 3 && t !== 'and')
  )
}

class WishlistController {
  /**
   * Best-effort check of whether each wishlist item already exists in a library
   * the user can access: the title (or main title) must match exactly after
   * normalization, and if the wishlist item has an author, at least one name
   * token must be shared. Sets item.libraryMatches = [{ libraryItemId, libraryId, libraryName, title }]
   *
   * @param {Object[]} items wishlist item JSON
   * @param {import('../models/User')} user
   */
  static async attachLibraryMatches(items, user) {
    if (!items.length) return
    const [rows] = await Database.sequelize.query(`
      SELECT li.id AS libraryItemId, li.libraryId, l.name AS libraryName, b.title, b.subtitle,
             (b.ebookFile IS NOT NULL) AS hasEbook, (COALESCE(json_array_length(b.audioFiles), 0) > 0) AS hasAudio,
             GROUP_CONCAT(a.name, '|') AS authors
      FROM libraryItems li
      JOIN books b ON li.mediaType = 'book' AND li.mediaId = b.id
      JOIN libraries l ON l.id = li.libraryId
      LEFT JOIN bookAuthors ba ON ba.bookId = b.id
      LEFT JOIN authors a ON a.id = ba.authorId
      WHERE li.isMissing = 0
      GROUP BY li.id`)

    const byTitle = new Map()
    for (const row of rows) {
      if (!user.checkCanAccessLibrary(row.libraryId)) continue
      for (const key of titleKeys(row.title)) {
        if (!byTitle.has(key)) byTitle.set(key, [])
        byTitle.get(key).push(row)
      }
    }

    for (const item of items) {
      const wantedAuthor = authorTokens(item.author)
      const seen = new Set()
      const matches = []
      for (const key of titleKeys(item.title)) {
        for (const row of byTitle.get(key) || []) {
          if (seen.has(row.libraryItemId)) continue
          if (wantedAuthor.size) {
            const have = authorTokens(row.authors)
            if (![...wantedAuthor].some((t) => have.has(t))) continue
          }
          seen.add(row.libraryItemId)
          matches.push({ libraryItemId: row.libraryItemId, libraryId: row.libraryId, libraryName: row.libraryName, title: row.title, hasEbook: !!row.hasEbook, hasAudio: !!row.hasAudio })
        }
      }
      item.libraryMatches = matches
    }
  }

  /**
   * GET: /api/wishlist
   * Get all wishlist items for the current user
   *
   * @param {WishlistControllerRequest} req
   * @param {Response} res
   */
  static async getWishlistItems(req, res) {
    try {
      // If user is admin or up, get all wishlist items
      const where = req.user.isAdminOrUp ? {} : { userId: req.user.id }

      const wishlistItems = await Database.wishlistItemModel.findAll({
        where,
        include: [
          {
            model: Database.libraryModel,
            as: 'library',
            attributes: ['id', 'name', 'mediaType', 'icon']
          },
          {
            model: Database.userModel,
            as: 'user',
            attributes: ['id', 'username', 'displayName']
          }
        ],
        order: [['createdAt', 'DESC']]
      })

      const json = wishlistItems.map((item) => item.toJSON())
      try {
        await WishlistController.attachLibraryMatches(json, req.user)
      } catch (error) {
        // Matching is a nicety; never fail the wishlist over it
        Logger.error('[WishlistController] Library match failed:', error)
      }
      res.json({ wishlistItems: json })
    } catch (error) {
      Logger.error(`[WishlistController] Error getting wishlist items for user ${req.user.id}:`, error)
      res.status(500).json({ error: 'Failed to get wishlist items' })
    }
  }

  /**
   * GET: /api/wishlist/count
   * Number of wishlist items (all users for admins, own items otherwise)
   *
   * @param {WishlistControllerRequest} req
   * @param {Response} res
   */
  static async getWishlistCount(req, res) {
    try {
      const where = req.user.isAdminOrUp ? {} : { userId: req.user.id }
      const count = await Database.wishlistItemModel.count({ where })
      res.json({ count })
    } catch (error) {
      Logger.error(`[WishlistController] Error counting wishlist items for user ${req.user.id}:`, error)
      res.status(500).json({ error: 'Failed to count wishlist items' })
    }
  }

  /**
   * POST: /api/wishlist
   * Add a new item to the wishlist
   *
   * @param {WishlistControllerRequest} req
   * @param {Response} res
   */
  static async addWishlistItem(req, res) {
    try {
      const { title, author, notes, coverPath, publishedDate, description, isbn, pageCount, categories, libraries } = req.body

      if (!title) {
        return res.status(400).json({ error: 'Title is required' })
      }

      const librariesToAdd = libraries || []
      if (librariesToAdd.length === 0) {
        return res.status(400).json({ error: 'At least one library is required' })
      }

      const createdItems = []
      const existingItems = []

      // Create separate items for each library
      for (const libraryId of librariesToAdd) {
        // Validate that the library exists and user has access
        const library = await Database.libraryModel.findByPk(libraryId)
        if (!library) {
          return res.status(400).json({ error: `Library with ID ${libraryId} not found` })
        }

        // Check if user has access to this library
        const userCanAccessLibrary = req.user.checkCanAccessLibrary(libraryId)
        if (!userCanAccessLibrary) {
          return res.status(403).json({ error: `Access denied to library "${library.name}"` })
        }

        // Check if item already exists for this user with this specific library
        const existingItem = await Database.wishlistItemModel.findOne({
          where: {
            userId: req.user.id,
            title: title,
            author: author || null,
            libraryId: libraryId
          }
        })

        if (existingItem) {
          existingItems.push(existingItem)
          continue
        }

        // Create new wishlist item for this library
        const wishlistItem = await Database.wishlistItemModel.create({
          title,
          author,
          notes,
          coverPath,
          publishedDate,
          description,
          isbn,
          pageCount,
          categories,
          libraryId,
          userId: req.user.id
        })

        createdItems.push(wishlistItem)
        Logger.info(`[WishlistController] Added item "${title}" to library "${library.name}" in wishlist for user ${req.user.id}`)
      }

      if (createdItems.length === 0 && existingItems.length > 0) {
        return res.status(400).json({ error: 'All items already exist in wishlist with specified libraries' })
      }

      // Return the created items (or existing ones if nothing was created) with library information
      const items = createdItems.length > 0 ? createdItems : existingItems
      
      // Re-fetch the items with library information included
      const itemsWithLibrary = await Database.wishlistItemModel.findAll({
        where: {
          id: items.map(item => item.id)
        },
        include: [
          {
            model: Database.libraryModel,
            as: 'library',
            attributes: ['id', 'name', 'mediaType', 'icon']
          }
        ],
        order: [['createdAt', 'DESC']]
      })

      const responseItems = itemsWithLibrary.map(item => item.toJSON())

      if (createdItems.length > 0) {
        res.status(201).json({ 
          wishlistItems: responseItems,
          message: `Added ${createdItems.length} item(s) to wishlist`
        })
      } else {
        res.json({ 
          wishlistItems: responseItems,
          message: 'Items already exist in wishlist'
        })
      }

    } catch (error) {
      Logger.error(`[WishlistController] Error adding wishlist item for user ${req.user.id}:`, error)
      res.status(500).json({ error: 'Failed to add wishlist item' })
    }
  }

  /**
   * PUT: /api/wishlist/:id
   * Update a wishlist item
   *
   * @param {WishlistControllerRequest} req
   * @param {Response} res
   */
  static async updateWishlistItem(req, res) {
    try {
      const { id } = req.params
      const { title, author, notes, coverPath, publishedDate, description, isbn, pageCount, categories, libraryId } = req.body

      const wishlistItem = await Database.wishlistItemModel.findOne({
        where: {
          id: id,
          userId: req.user.id
        }
      })

      if (!wishlistItem) {
        return res.status(404).json({ error: 'Wishlist item not found' })
      }

      // If libraryId is being updated, validate the library
      if (libraryId !== undefined && libraryId !== wishlistItem.libraryId) {
        if (libraryId) {
          const library = await Database.libraryModel.findByPk(libraryId)
          if (!library) {
            return res.status(400).json({ error: `Library with ID ${libraryId} not found` })
          }

          // Check if user has access to this library
          const userCanAccessLibrary = req.user.checkCanAccessLibrary(libraryId)
          if (!userCanAccessLibrary) {
            return res.status(403).json({ error: `Access denied to library "${library.name}"` })
          }
        }
      }

      // Update the item
      await wishlistItem.update({
        title: title || wishlistItem.title,
        author: author !== undefined ? author : wishlistItem.author,
        notes: notes !== undefined ? notes : wishlistItem.notes,
        coverPath: coverPath !== undefined ? coverPath : wishlistItem.coverPath,
        publishedDate: publishedDate !== undefined ? publishedDate : wishlistItem.publishedDate,
        description: description !== undefined ? description : wishlistItem.description,
        isbn: isbn !== undefined ? isbn : wishlistItem.isbn,
        pageCount: pageCount !== undefined ? pageCount : wishlistItem.pageCount,
        categories: categories !== undefined ? categories : wishlistItem.categories,
        libraryId: libraryId !== undefined ? libraryId : wishlistItem.libraryId
      })

      // Get library name for logging
      const library = wishlistItem.libraryId ? await Database.libraryModel.findByPk(wishlistItem.libraryId) : null
      const libraryName = library ? library.name : 'No Library'

      Logger.info(`[WishlistController] Updated wishlist item "${wishlistItem.title}" in library "${libraryName}" for user ${req.user.id}`)
      
      // Re-fetch the item with library information included
      const updatedItemWithLibrary = await Database.wishlistItemModel.findOne({
        where: {
          id: wishlistItem.id
        },
        include: [
          {
            model: Database.libraryModel,
            as: 'library',
            attributes: ['id', 'name', 'mediaType', 'icon']
          }
        ]
      })
      
      res.json({ wishlistItem: updatedItemWithLibrary.toJSON() })

    } catch (error) {
      Logger.error(`[WishlistController] Error updating wishlist item for user ${req.user.id}:`, error)
      res.status(500).json({ error: 'Failed to update wishlist item' })
    }
  }

  /**
   * DELETE: /api/wishlist/:id
   * Delete a wishlist item
   *
   * @param {WishlistControllerRequest} req
   * @param {Response} res
   */
  static async deleteWishlistItem(req, res) {
    try {
      const { id } = req.params

      // If user is admin, find item without userId filter
      const where = req.user.isAdminOrUp ? { id } : { id, userId: req.user.id }

      const wishlistItem = await Database.wishlistItemModel.findOne({
        where
      })

      if (!wishlistItem) {
        return res.status(404).json({ error: 'Wishlist item not found' })
      }

      // Fetch request goes with the item (SQLite foreign keys are not enforced)
      await Database.audiobookRequestModel.destroy({ where: { wishlistItemId: wishlistItem.id } })
      await wishlistItem.destroy()

      Logger.info(`[WishlistController] Deleted wishlist item "${wishlistItem.title}" ${req.user.isAdminOrUp ? `(owned by user ${wishlistItem.userId})` : ''} by user ${req.user.id}`)
      res.json({ message: 'Wishlist item deleted successfully' })

    } catch (error) {
      Logger.error(`[WishlistController] Error deleting wishlist item for user ${req.user.id}:`, error)
      res.status(500).json({ error: 'Failed to delete wishlist item' })
    }
  }

  /**
   * GET: /api/wishlist/search
   * Proxy a Google Books search through the server so the API key stays server-side.
   *
   * @param {WishlistControllerRequest} req
   * @param {Response} res
   */
  static async searchGoogleBooks(req, res) {
    const query = (req.query.q || '').toString().trim()
    if (!query) {
      return res.status(400).json({ error: 'Search query is required' })
    }

    const maxResults = Math.min(parseInt(req.query.maxResults, 10) || 8, 40)
    const apiKey = Database.serverSettings?.googleBooksApiKey || process.env.GOOGLE_BOOKS_API_KEY || ''

    let url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(query)}&maxResults=${maxResults}`
    if (apiKey) url += `&key=${encodeURIComponent(apiKey)}`

    try {
      const response = await axios.get(url, { timeout: 10000 })
      const items = response.data?.items || []

      res.json({
        results: items.map((item) => {
          const volumeInfo = item.volumeInfo || {}
          const imageLinks = volumeInfo.imageLinks || {}
          return {
            id: item.id,
            title: volumeInfo.title || 'Unknown Title',
            authors: volumeInfo.authors ? volumeInfo.authors.join(', ') : 'Unknown Author',
            publishedDate: volumeInfo.publishedDate || null,
            coverPath: (imageLinks.thumbnail || imageLinks.smallThumbnail || '').replace(/^http:/, 'https:') || null,
            description: volumeInfo.description || '',
            isbn: volumeInfo.industryIdentifiers?.[0]?.identifier || null,
            pageCount: volumeInfo.pageCount || null,
            categories: volumeInfo.categories || []
          }
        })
      })
    } catch (error) {
      const status = error.response?.status
      if (status === 429) {
        Logger.error(`[WishlistController] Google Books search rate limited (HTTP 429). ${apiKey ? 'The configured API key has exceeded its quota.' : 'No API key configured - requests use a shared global quota that is frequently exhausted.'}`)
        return res.status(503).json({
          error: apiKey ? 'Google Books quota exceeded for the configured API key. Try again later.' : 'Google Books is rate limited. An administrator needs to configure a Google Books API key in server settings.'
        })
      }
      Logger.error(`[WishlistController] Google Books search error for user ${req.user.id}:`, error.message)
      res.status(502).json({ error: 'Google Books search failed. Please try again.' })
    }
  }
}

module.exports = WishlistController
