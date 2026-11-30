const { Model, DataTypes } = require('sequelize')

/**
 * An RSS/Atom feed subscribed to by an Articles library (see ArticleManager).
 * New entries are captured as EPUBs into the library; entries present at subscribe time are only marked seen.
 */
class ArticleFeed extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {UUIDV4} */
    this.libraryId
    /** @type {string} */
    this.url
    /** @type {string} */
    this.title
    /** @type {string} */
    this.siteUrl
    /** @type {boolean} */
    this.enabled
    /** @type {Date} */
    this.lastCheck
    /** @type {string} */
    this.lastError
    /** @type {number} consecutive failed checks; feed is disabled after ArticleManager.MAX_FEED_FAILURES */
    this.failCount
    /** @type {Date} */
    this.createdAt
    /** @type {Date} */
    this.updatedAt
  }

  /**
   * @param {import('../Database').sequelize} sequelize
   */
  static init(sequelize) {
    super.init(
      {
        id: {
          type: DataTypes.UUID,
          defaultValue: DataTypes.UUIDV4,
          primaryKey: true
        },
        libraryId: {
          type: DataTypes.UUID,
          allowNull: false,
          references: { model: 'libraries', key: 'id' },
          onDelete: 'CASCADE'
        },
        url: {
          type: DataTypes.STRING,
          allowNull: false
        },
        title: DataTypes.STRING,
        siteUrl: DataTypes.STRING,
        enabled: {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: true
        },
        lastCheck: DataTypes.DATE,
        lastError: DataTypes.TEXT,
        failCount: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0
        }
      },
      {
        sequelize,
        modelName: 'articleFeed',
        indexes: [{ unique: true, fields: ['libraryId', 'url'] }]
      }
    )
  }

  toJSON() {
    return {
      id: this.id,
      libraryId: this.libraryId,
      url: this.url,
      title: this.title,
      siteUrl: this.siteUrl,
      enabled: this.enabled,
      lastCheck: this.lastCheck?.valueOf() || null,
      lastError: this.lastError,
      failCount: this.failCount,
      createdAt: this.createdAt?.valueOf() || null
    }
  }
}

module.exports = ArticleFeed
