const { Model, DataTypes } = require('sequelize')

/**
 * A new upload seen on an indexer's audiobook feed (AudioBook Bay, TorrentDay...),
 * collected by AudiobookFetchManager so an admin can browse new releases and grab one.
 */
class AudiobookFeedItem extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {string} indexerId + info hash (or guid); one row per upload */
    this.key
    /** @type {string} */
    this.indexerId
    /** @type {string} */
    this.indexerName
    /** @type {boolean} last-resort indexer (private tracker with seeding rules) */
    this.lastResort
    /** @type {string} release name as posted */
    this.name
    /** @type {string} parsed from the name */
    this.bookTitle
    /** @type {string} parsed from the name */
    this.author
    /** @type {string} e.g. M4B, MP3 */
    this.format
    /** @type {string} e.g. 128 Kbps */
    this.bitrate
    /** @type {'en'|'other'} */
    this.language
    /** @type {number} */
    this.size
    /** @type {number} */
    this.seeders
    /** @type {Date} */
    this.publishedAt
    /** @type {Object} what is needed to grab it: { magnetUrl, downloadUrl, infoHash, label } */
    this.release
    /** @type {boolean} */
    this.dismissed
    /** @type {UUIDV4} audiobookRequest created when it was grabbed */
    this.requestId
    /** @type {{asin, cover, description, narrator, duration}|{none:true}|null} Audible lookup; null = not looked up yet */
    this.info
    /** @type {string[]|null} AudioBook Bay categories, or the indexer's fixed genre; null = not classified yet */
    this.genres
    /** @type {Date} */
    this.createdAt
  }

  static init(sequelize) {
    super.init(
      {
        id: {
          type: DataTypes.UUID,
          defaultValue: DataTypes.UUIDV4,
          primaryKey: true
        },
        key: {
          type: DataTypes.STRING,
          allowNull: false,
          unique: true
        },
        indexerId: DataTypes.STRING,
        indexerName: DataTypes.STRING,
        lastResort: {
          type: DataTypes.BOOLEAN,
          defaultValue: false
        },
        name: DataTypes.STRING,
        bookTitle: DataTypes.STRING,
        author: DataTypes.STRING,
        format: DataTypes.STRING,
        bitrate: DataTypes.STRING,
        language: {
          type: DataTypes.STRING,
          defaultValue: 'en'
        },
        size: DataTypes.BIGINT,
        seeders: DataTypes.INTEGER,
        publishedAt: DataTypes.DATE,
        release: DataTypes.JSON,
        dismissed: {
          type: DataTypes.BOOLEAN,
          defaultValue: false
        },
        requestId: DataTypes.UUID,
        info: DataTypes.JSON,
        genres: DataTypes.JSON
      },
      {
        sequelize,
        modelName: 'audiobookFeedItem',
        indexes: [{ fields: ['publishedAt'] }]
      }
    )
  }

  toJSONForClient() {
    return {
      id: this.id,
      indexerId: this.indexerId,
      indexerName: this.indexerName,
      lastResort: this.lastResort,
      name: this.name,
      bookTitle: this.bookTitle,
      author: this.author,
      format: this.format,
      bitrate: this.bitrate,
      language: this.language,
      size: this.size,
      seeders: this.seeders,
      publishedAt: this.publishedAt,
      dismissed: this.dismissed,
      requestId: this.requestId,
      info: this.info && !this.info.none ? this.info : null,
      genres: this.genres || [],
      createdAt: this.createdAt
    }
  }
}

module.exports = AudiobookFeedItem
