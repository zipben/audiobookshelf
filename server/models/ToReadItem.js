const { Model, DataTypes } = require('sequelize')

/**
 * A single book on a user's to-read list.
 *
 * Deliberately scoped to the user and the library item only, with no libraryId
 * of its own, so one list spans every library the user can access. The library
 * a book lives in is read through the library item when the list is rendered.
 */
class ToReadItem extends Model {
  /**
   * Initialize model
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
        userId: {
          type: DataTypes.UUID,
          allowNull: false,
          references: {
            model: 'users',
            key: 'id'
          },
          onDelete: 'CASCADE'
        },
        libraryItemId: {
          type: DataTypes.UUID,
          allowNull: false,
          references: {
            model: 'libraryItems',
            key: 'id'
          },
          onDelete: 'CASCADE'
        }
      },
      {
        sequelize,
        modelName: 'toReadItem',
        indexes: [
          {
            fields: ['userId']
          },
          {
            // A book is either on the list or it is not, so adding it twice is
            // a no-op rather than a second row
            unique: true,
            fields: ['userId', 'libraryItemId']
          }
        ]
      }
    )
  }

  /**
   * Setup model associations
   * @param {import('../Database').models} models
   */
  static associate(models) {
    ToReadItem.belongsTo(models.user, {
      foreignKey: 'userId',
      as: 'user'
    })
    ToReadItem.belongsTo(models.libraryItem, {
      foreignKey: 'libraryItemId',
      as: 'libraryItem'
    })
  }

  /**
   * Library item ids on a user's list, most recently added first
   *
   * @param {string} userId
   * @returns {Promise<string[]>}
   */
  static async getLibraryItemIdsForUser(userId) {
    const toReadItems = await this.findAll({
      where: { userId },
      attributes: ['libraryItemId'],
      order: [['createdAt', 'DESC']]
    })
    return toReadItems.map((toReadItem) => toReadItem.libraryItemId)
  }
}

module.exports = ToReadItem
