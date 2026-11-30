const { Model, DataTypes } = require('sequelize')

/**
 * One article URL or feed entry known to an Articles library.
 * status 'seen' = existed when its feed was subscribed (never captured),
 * 'captured' = saved as a library item, 'failed' = capture error (retried on manual capture).
 */
class ArticleSource extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {UUIDV4} */
    this.libraryId
    /** @type {UUIDV4} */
    this.feedId
    /** @type {string} feed entry guid (null for manual captures) */
    this.guid
    /** @type {string} normalized article URL */
    this.url
    /** @type {string} */
    this.title
    /** @type {UUIDV4} */
    this.libraryItemId
    /** @type {'seen'|'captured'|'failed'} */
    this.status
    /** @type {string} */
    this.error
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
        feedId: {
          type: DataTypes.UUID,
          allowNull: true,
          references: { model: 'articleFeeds', key: 'id' },
          onDelete: 'SET NULL'
        },
        guid: DataTypes.STRING,
        url: DataTypes.STRING,
        title: DataTypes.STRING,
        libraryItemId: {
          type: DataTypes.UUID,
          allowNull: true,
          references: { model: 'libraryItems', key: 'id' },
          onDelete: 'SET NULL'
        },
        status: {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'seen'
        },
        error: DataTypes.TEXT
      },
      {
        sequelize,
        modelName: 'articleSource',
        indexes: [{ fields: ['libraryId', 'url'] }, { unique: true, fields: ['feedId', 'guid'] }]
      }
    )
  }
}

module.exports = ArticleSource
