const { Model, DataTypes } = require('sequelize')

/**
 * Pairs an audiobook with the ebook of the same book so listening and reading
 * positions stay in sync (see ReadAlongManager).
 *
 * A link belongs to the books, not to a user: the alignment only depends on the
 * files, so one admin links a pair and every user's progress syncs.
 * Both ids may point at the same library item when it has audio and an EPUB.
 */
class ReadAlongLink extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {UUIDV4} */
    this.audioLibraryItemId
    /** @type {UUIDV4} */
    this.ebookLibraryItemId
    /** @type {string} hash of the audio and ebook files the map was built from; names its folder */
    this.contentKey
    /** @type {'queued'|'aligning'|'ready'|'failed'|'stale'} */
    this.status
    /** @type {number} */
    this.progress
    /** @type {number} share of ebook sentences that were heard in the audio */
    this.coverage
    /** @type {string} */
    this.error
    /** @type {string} */
    this.alignerVersion
    /** @type {UUIDV4} */
    this.createdByUserId
    /** @type {Date} */
    this.createdAt
    /** @type {Date} */
    this.updatedAt
  }

  /**
   * Initialize model
   * @param {import('../Database').sequelize} sequelize
   */
  static init(sequelize) {
    // A fresh object per column: Sequelize writes the column name into the definition
    const libraryItemRef = () => ({
      type: DataTypes.UUID,
      allowNull: false,
      references: {
        model: 'libraryItems',
        key: 'id'
      },
      onDelete: 'CASCADE'
    })
    super.init(
      {
        id: {
          type: DataTypes.UUID,
          defaultValue: DataTypes.UUIDV4,
          primaryKey: true
        },
        audioLibraryItemId: libraryItemRef(),
        ebookLibraryItemId: libraryItemRef(),
        contentKey: DataTypes.STRING,
        status: {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'queued'
        },
        progress: {
          type: DataTypes.FLOAT,
          defaultValue: 0
        },
        coverage: DataTypes.FLOAT,
        error: DataTypes.TEXT,
        alignerVersion: DataTypes.STRING,
        createdByUserId: {
          type: DataTypes.UUID,
          allowNull: true,
          references: {
            model: 'users',
            key: 'id'
          },
          onDelete: 'SET NULL'
        }
      },
      {
        sequelize,
        modelName: 'readAlongLink',
        indexes: [
          // A book is in at most one link per side
          { unique: true, fields: ['audioLibraryItemId'] },
          { unique: true, fields: ['ebookLibraryItemId'] }
        ]
      }
    )
  }

  /**
   * @param {string} libraryItemId
   * @returns {Promise<ReadAlongLink|null>}
   */
  static findForItem(libraryItemId) {
    const { Op } = require('sequelize')
    return this.findOne({
      where: {
        [Op.or]: [{ audioLibraryItemId: libraryItemId }, { ebookLibraryItemId: libraryItemId }]
      }
    })
  }

  toJSON() {
    return {
      id: this.id,
      audioLibraryItemId: this.audioLibraryItemId,
      ebookLibraryItemId: this.ebookLibraryItemId,
      status: this.status,
      progress: this.progress,
      coverage: this.coverage,
      error: this.error,
      alignerVersion: this.alignerVersion,
      createdByUserId: this.createdByUserId,
      createdAt: this.createdAt?.valueOf(),
      updatedAt: this.updatedAt?.valueOf()
    }
  }
}

module.exports = ReadAlongLink
