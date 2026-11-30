const { Request, Response, NextFunction } = require('express')
const Logger = require('../Logger')
const Database = require('../Database')
const ArticleManager = require('../managers/ArticleManager')
const { ArticleError } = require('../managers/ArticleManager')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

function sendError(res, error, context) {
  if (error instanceof ArticleError) return res.status(error.status).send(error.message)
  Logger.error(`[ArticleController] ${context}`, error)
  return res.status(500).send(error.message || 'Something went wrong')
}

class ArticleController {
  constructor() {}

  /**
   * POST: /api/libraries/:id/articles  {url}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async captureUrl(req, res) {
    if (!req.user.canUpload) return res.sendStatus(403)
    const url = req.body?.url
    if (!url || typeof url !== 'string') return res.status(400).send('url is required')
    try {
      const result = await ArticleManager.captureUrl(req.params.id, url)
      res.json({ libraryItemId: result.libraryItemId, existing: result.existing, title: result.libraryItem?.media?.title || null })
    } catch (error) {
      sendError(res, error, `captureUrl ${url}`)
    }
  }

  /**
   * POST: /api/libraries/:id/articles/pdf  multipart: file, title?, author?, site?
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async uploadPdf(req, res) {
    if (!req.user.canUpload) return res.sendStatus(403)
    const file = req.files?.file
    if (!file || Array.isArray(file)) return res.status(400).send('Attach one PDF as "file"')
    const str = (v) => (typeof v === 'string' ? v : '')
    try {
      const libraryItem = await ArticleManager.capturePdf(req.params.id, file, { title: str(req.body?.title), author: str(req.body?.author), site: str(req.body?.site) })
      res.json({ libraryItemId: libraryItem.id, title: libraryItem.media?.title || null })
    } catch (error) {
      sendError(res, error, 'uploadPdf')
    }
  }

  /**
   * GET: /api/libraries/:id/article-feeds
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getFeeds(req, res) {
    try {
      await ArticleManager.getArticlesLibrary(req.params.id)
      res.json({ feeds: await ArticleManager.getFeeds(req.params.id) })
    } catch (error) {
      sendError(res, error, 'getFeeds')
    }
  }

  /**
   * POST: /api/libraries/:id/article-feeds  {url}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async addFeed(req, res) {
    const url = req.body?.url
    if (!url || typeof url !== 'string') return res.status(400).send('url is required')
    try {
      const feed = await ArticleManager.addFeed(req.params.id, url)
      res.json(feed.toJSON())
    } catch (error) {
      sendError(res, error, `addFeed ${url}`)
    }
  }

  /**
   * PATCH: /api/article-feeds/:feedId  {enabled}
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateFeed(req, res) {
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).send('enabled must be a boolean')
    // Re-enabling clears the failure streak so the feed gets a fresh set of tries
    await req.articleFeed.update(req.body.enabled ? { enabled: true, failCount: 0 } : { enabled: false })
    res.json(req.articleFeed.toJSON())
  }

  /**
   * DELETE: /api/article-feeds/:feedId  (captured articles are kept)
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async removeFeed(req, res) {
    await Database.articleSourceModel.destroy({ where: { feedId: req.articleFeed.id, status: ['seen', 'failed'] } })
    await req.articleFeed.destroy()
    res.sendStatus(200)
  }

  /**
   * POST: /api/article-feeds/:feedId/check
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async checkFeed(req, res) {
    try {
      const stats = await ArticleManager.checkFeed(req.articleFeed)
      res.json({ ...stats, feed: req.articleFeed.toJSON() })
    } catch (error) {
      sendError(res, error, 'checkFeed')
    }
  }

  /**
   * Feed management is admin only
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  adminMiddleware(req, res, next) {
    if (!req.user.isAdminOrUp) {
      Logger.warn(`[ArticleController] Non-admin user "${req.user.username}" attempted to manage article feeds`)
      return res.sendStatus(403)
    }
    next()
  }

  /**
   * Loads req.articleFeed (admin only)
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  async feedMiddleware(req, res, next) {
    if (!req.user.isAdminOrUp) return res.sendStatus(403)
    const feed = await Database.articleFeedModel.findByPk(req.params.feedId)
    if (!feed) return res.sendStatus(404)
    req.articleFeed = feed
    next()
  }
}
module.exports = new ArticleController()
