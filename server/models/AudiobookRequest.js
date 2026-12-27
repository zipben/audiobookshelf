const { Model, DataTypes } = require('sequelize')

/**
 * The audiobook edition chosen for a wish list item, plus where fetching it stands
 * (see AudiobookFetchManager).
 *
 * One request per wish list item. The edition comes from an Audible search when the
 * item is added; the release is picked by an admin from a ranked torrent search;
 * everything after that (download on the seedbox, FTP sync to staging, filing into
 * the library, matching by ASIN) runs on its own.
 */
class AudiobookRequest extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {UUIDV4} */
    this.wishlistItemId
    /** @type {string} */
    this.asin
    /** @type {'reading'|'drama'} */
    this.editionType
    /** @type {Object} Audible search result (BookFinder/Audible cleanResult shape) */
    this.edition
    /** @type {'wanted'|'grabbed'|'downloading'|'syncing'|'importing'|'done'|'failed'} */
    this.status
    /** @type {string} */
    this.statusMessage
    /** @type {number} 0-1 download progress on the seedbox */
    this.progress
    /** @type {Object} the release that was grabbed: { title, indexer, size, seeders, infoHash, label } */
    this.release
    /** @type {string} lowercase hex info hash in Deluge */
    this.torrentHash
    /** @type {string} torrent name in Deluge = top-level name in staging */
    this.torrentName
    /** @type {string[]} info hashes / titles that must not be offered again */
    this.blocklist
    /** @type {string} folder the book was filed into */
    this.importedPath
    /** @type {UUIDV4} */
    this.libraryItemId
    /** @type {boolean} torrent still has to be removed from the seedbox once it stops seeding */
    this.cleanupPending
    /** @type {{name:string, title:string, durationMin:number, root:string, files:string[]}[]|null} other books of a collection, waiting in staging */
    this.extras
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
        wishlistItemId: {
          type: DataTypes.UUID,
          allowNull: false,
          unique: true,
          references: { model: 'wishlistItems', key: 'id' },
          onDelete: 'CASCADE'
        },
        asin: DataTypes.STRING,
        editionType: {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'reading'
        },
        edition: DataTypes.JSON,
        status: {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'wanted'
        },
        statusMessage: DataTypes.TEXT,
        progress: {
          type: DataTypes.FLOAT,
          defaultValue: 0
        },
        release: DataTypes.JSON,
        torrentHash: DataTypes.STRING,
        torrentName: DataTypes.STRING,
        blocklist: {
          type: DataTypes.JSON,
          defaultValue: []
        },
        importedPath: DataTypes.STRING,
        libraryItemId: DataTypes.UUID,
        cleanupPending: {
          type: DataTypes.BOOLEAN,
          defaultValue: false
        },
        extras: DataTypes.JSON
      },
      {
        sequelize,
        modelName: 'audiobookRequest'
      }
    )
  }

  static associate(models) {
    AudiobookRequest.belongsTo(models.wishlistItem, {
      foreignKey: 'wishlistItemId',
      as: 'wishlistItem'
    })
  }

  toJSONForClient() {
    return {
      id: this.id,
      wishlistItemId: this.wishlistItemId,
      asin: this.asin,
      editionType: this.editionType,
      edition: this.edition,
      status: this.status,
      statusMessage: this.statusMessage,
      progress: this.progress,
      release: this.release,
      torrentName: this.torrentName,
      blocklistCount: (this.blocklist || []).length,
      importedPath: this.importedPath,
      libraryItemId: this.libraryItemId,
      cleanupPending: this.cleanupPending,
      extras: (this.extras || []).map((e) => ({ name: e.name, title: e.title, durationMin: e.durationMin })),
      updatedAt: this.updatedAt
    }
  }
}

module.exports = AudiobookRequest
