const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const EmailSettings = require('../../../server/objects/settings/EmailSettings')
const TokenManager = require('../../../server/auth/TokenManager')
const manager = require('../../../server/managers/NewBooksDigestManager')
const digest = require('../../../server/utils/newBooksDigest')

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2027-01-01T14:00:00Z') // Friday 9 AM in Detroit

describe('newBooksDigest utils', () => {
  it('converts zoned times on both sides of a daylight saving change', () => {
    expect(digest.zonedTimeToTimestamp('2027-01-01', '09:00', 'America/Detroit')).to.equal(NOW)
    expect(digest.zonedTimeToTimestamp('2027-07-02', '09:00', 'America/Detroit')).to.equal(Date.parse('2027-07-02T13:00:00Z'))
    expect(digest.zonedTimeToTimestamp('2027-03-14', '09:00', 'America/Detroit')).to.equal(Date.parse('2027-03-14T13:00:00Z'))
  })

  it('keeps the weekday when sends were missed', () => {
    const settings = { nextSendDate: '2027-01-01', sendTime: '09:00', timeZone: 'America/Detroit', intervalDays: 7 }
    expect(digest.getFollowingSendDate(settings, NOW)).to.equal('2027-01-08')
    expect(digest.getFollowingSendDate(settings, NOW + 16 * DAY)).to.equal('2027-01-22')
  })

  it('validates settings', () => {
    expect(digest.validateSettings({ publicUrl: 'https://books.example.com/audiobookshelf/' }, '/audiobookshelf').values.publicUrl).to.equal('https://books.example.com')
    for (const payload of [{ publicUrl: 'javascript:alert(1)' }, { publicUrl: 'books' }, { intervalDays: 0 }, { intervalDays: 1.5 }, { nextSendDate: '2027-02-30' }, { sendTime: '25:00' }, { timeZone: 'Nope' }]) {
      expect(digest.validateSettings(payload).error, JSON.stringify(payload)).to.be.a('string')
    }
    expect(digest.validateSettings({ coveredUntil: 5, run: {} }).values).to.deep.equal({})
  })

  it('only accepts an unsubscribe signature for its own user', () => {
    const sig = digest.getUnsubscribeSignature('a', 'secret')
    expect(digest.isValidUnsubscribeSignature('a', sig, 'secret')).to.be.true
    expect(digest.isValidUnsubscribeSignature('b', sig, 'secret')).to.be.false
    expect(digest.isValidUnsubscribeSignature('a', undefined, 'secret')).to.be.false
  })
})

describe('NewBooksDigestManager', () => {
  let sent, transporter, libA, libB

  const addBook = async (library, title, createdAt, book = {}) => {
    const media = await Database.bookModel.create({ title, audioFiles: [], tags: [], narrators: [], genres: [], chapters: [], ...book })
    const item = await Database.libraryItemModel.create({ libraryFiles: [], mediaId: media.id, mediaType: 'book', libraryId: library.id })
    await Database.sequelize.query('UPDATE libraryItems SET createdAt = :createdAt WHERE id = :id', { replacements: { createdAt: new Date(createdAt), id: item.id } })
    return item
  }
  const addUser = (username, { libraries = null, explicit = true, newBooksEmail = true, ...values } = {}) =>
    Database.userModel.create({
      username,
      email: `${username}@example.com`,
      type: 'user',
      isActive: true,
      permissions: { accessAllLibraries: !libraries, librariesAccessible: libraries || [], accessAllTags: true, itemTagsSelected: [], accessExplicitContent: explicit },
      extraData: { newBooksEmail },
      ...values
    })

  beforeEach(async () => {
    global.ServerSettings = {}
    global.RouterBasePath = '/audiobookshelf'
    TokenManager.TokenSecret = 'secret'
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    Database.emailSettings = new EmailSettings()
    Object.assign(Database.emailSettings.newBooksDigest, { enabled: true, nextSendDate: '2027-01-01', timeZone: 'America/Detroit', publicUrl: 'https://books.example.com' })
    manager.retryAt = 0

    sent = []
    transporter = { verify: sinon.stub().resolves(true), sendMail: sinon.stub().callsFake(async (mail) => sent.push(mail)) }
    sinon.stub(manager.emailManager, 'getTransporter').returns(transporter)
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'error')

    libA = await Database.libraryModel.create({ name: 'Lib A', displayOrder: 1, mediaType: 'book', settings: {} })
    libB = await Database.libraryModel.create({ name: 'Lib B', displayOrder: 2, mediaType: 'book', settings: {} })
    await addBook(libA, 'Alpha <b>', NOW - DAY)
    await addBook(libB, 'Secret Beta', NOW - 2 * DAY)
    await addBook(libA, 'Spicy', NOW - 3 * DAY, { explicit: true })
    await addBook(libA, 'Old One', NOW - 8 * DAY)
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  it('emails only opted in, active users, with only the books they can access', async () => {
    await addUser('all')
    await addUser('limited', { libraries: [libA.id], explicit: false })
    await addUser('nolibs', { libraries: ['other'] })
    await addUser('optedout', { newBooksEmail: false })
    await addUser('default', { extraData: {} })
    await addUser('disabled', { isActive: false })
    await addUser('noemail', { email: null })

    await manager.tick(NOW)

    expect(sent.map((m) => m.to)).to.deep.equal(['all@example.com', 'limited@example.com'])
    expect(sent[0].subject).to.equal('3 new books on Bookfire')
    expect(sent[0].html).to.include('Secret Beta').and.not.include('Old One')
    expect(sent[0].html).to.include('Alpha &#60;b&#62;')
    for (const body of [sent[1].html, sent[1].text]) {
      expect(body).to.include('Alpha').and.not.include('Beta').and.not.include('Lib B').and.not.include('Spicy').and.not.include(libB.id)
    }
  })

  it('sends once, then covers only books added since', async () => {
    await addUser('all')
    await manager.tick(NOW - 60000)
    expect(sent).to.have.length(0)
    await manager.tick(NOW)
    await manager.tick(NOW + 60000)
    expect(sent).to.have.length(1)
    expect(manager.settings.nextSendDate).to.equal('2027-01-08')

    await manager.tick(NOW + 7 * DAY) // nothing new
    expect(sent).to.have.length(1)
    await addBook(libA, 'Gamma', NOW + 8 * DAY)
    await manager.tick(NOW + 14 * DAY)
    expect(sent).to.have.length(2)
    expect(sent[1].subject).to.equal('1 new book on Bookfire')
  })

  it('does not count the send as done when the mail server is down', async () => {
    await addUser('all')
    transporter.verify.rejects(new Error('down'))
    await manager.tick(NOW)
    expect(manager.settings.coveredUntil).to.be.null
    transporter.verify.resolves(true)
    await manager.tick(NOW + 60000) // waits an hour
    expect(sent).to.have.length(0)
    await manager.tick(NOW + 61 * 60000)
    expect(sent).to.have.length(1)
  })

  it('retries only the users that failed, and gives up after 3 attempts', async () => {
    await addUser('good')
    await addUser('bad')
    transporter.sendMail.callsFake(async (mail) => {
      if (mail.to.startsWith('bad')) throw new Error('rejected')
      sent.push(mail)
    })
    for (let i = 0; i < 5; i++) await manager.tick(NOW + i * 61 * 60000)
    expect(sent).to.have.length(1)
    expect(transporter.sendMail.callCount).to.equal(4)
    expect(manager.settings.run).to.be.null
  })

  it('finishes an interrupted send after a restart', async () => {
    await addUser('first')
    const second = await addUser('second')
    const saved = Database.emailSettings.toJSON()
    saved.newBooksDigest.run = { since: NOW - 7 * DAY, until: NOW, remaining: [second.id], attempts: 0 }
    Database.emailSettings = new EmailSettings(JSON.parse(JSON.stringify(saved)))
    await manager.tick(NOW + 60000)
    expect(sent.map((m) => m.to)).to.deep.equal(['second@example.com'])
  })

  it('leaves out excluded libraries', async () => {
    await addUser('all')
    manager.settings.excludedLibraryIds = [libB.id]
    await manager.tick(NOW)
    expect(sent[0].html).to.not.include('Beta')
  })

  it('previews without a working unsubscribe link', async () => {
    const user = await addUser('all')
    const { html } = await manager.preview(user)
    expect(html).to.not.include('/public/unsubscribe')
  })

  it('refuses to turn on without an address or a future date', async () => {
    expect(await manager.updateSettings({ publicUrl: null }, NOW - DAY)).to.include('public address')
    expect(await manager.updateSettings({ enabled: true }, NOW)).to.include('future')
    expect(await manager.updateSettings({ enabled: true }, NOW - DAY)).to.be.null
  })
})
