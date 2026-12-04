const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const LibraryController = require('../../../server/controllers/LibraryController')
const SocketAuthority = require('../../../server/SocketAuthority')
const Logger = require('../../../server/Logger')

describe('LibraryController library description', () => {
  let library

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    library = await Database.libraryModel.create({
      name: 'Test Library',
      mediaType: 'book',
      settings: Database.libraryModel.getDefaultLibrarySettingsForMediaType('book')
    })
    library = await Database.libraryModel.findByIdWithFolders(library.id)
    sinon.stub(SocketAuthority, 'emitter')
    sinon.stub(Database, 'resetLibraryIssuesFilterData').resolves()
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'error')
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.close()
  })

  const update = async (body) => {
    const res = { json: sinon.spy(), status: sinon.stub(), send: sinon.spy(), sendStatus: sinon.spy() }
    res.status.returns(res)
    const req = { user: { isAdminOrUp: true, username: 'admin' }, library, body }
    await LibraryController.update.call({ cronManager: {} }, req, res)
    return res
  }

  it('defaults to an empty description', () => {
    expect(Database.libraryModel.getDefaultLibrarySettingsForMediaType('book').description).to.equal('')
    expect(Database.libraryModel.getDefaultLibrarySettingsForMediaType('podcast').description).to.equal('')
  })

  it('saves a trimmed description and emits the update', async () => {
    const res = await update({ settings: { description: '  Books for the road trip.\nMostly westerns-free.  ' } })
    expect(res.json.calledOnce).to.be.true
    expect(res.json.firstCall.args[0].settings.description).to.equal('Books for the road trip.\nMostly westerns-free.')
    expect(SocketAuthority.emitter.calledWith('library_updated')).to.be.true

    const reloaded = await Database.libraryModel.findByPk(library.id)
    expect(reloaded.settings.description).to.equal('Books for the road trip.\nMostly westerns-free.')
  })

  it('caps the description length', async () => {
    const res = await update({ settings: { description: 'x'.repeat(5000) } })
    expect(res.json.firstCall.args[0].settings.description).to.have.lengthOf(Database.libraryModel.maxDescriptionLength)
  })

  it('clears the description with null', async () => {
    await update({ settings: { description: 'Something' } })
    const res = await update({ settings: { description: null } })
    expect(res.json.firstCall.args[0].settings.description).to.equal('')
  })

  it('rejects a non-string description', async () => {
    const res = await update({ settings: { description: 42 } })
    expect(res.status.calledWith(400)).to.be.true
    expect(res.json.called).to.be.false
  })
})
