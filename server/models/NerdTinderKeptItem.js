const { Model, DataTypes } = require('sequelize')

/**
 * A book someone chose to keep in a completed Nerd Tinder session.
 *
 * Flags are shared by every admin rather than per user: the tool is for pruning the
 * library itself, so once a book has been judged worth keeping nobody needs to see
 * it again. `userId` only records who flagged it.
 */
class NerdTinderKeptItem extends Model {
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
        libraryItemId: {
          type: DataTypes.UUID,
          allowNull: false,
          references: {
            model: 'libraryItems',
            key: 'id'
          },
          onDelete: 'CASCADE'
        },
        userId: {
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
        modelName: 'nerdTinderKeptItem',
        updatedAt: false,
        indexes: [
          {
            // A book is either flagged or it is not
            unique: true,
            fields: ['libraryItemId']
          }
        ]
      }
    )
  }
}

module.exports = NerdTinderKeptItem
