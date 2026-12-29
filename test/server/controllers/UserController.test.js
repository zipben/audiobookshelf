const { expect } = require('chai')
const sinon = require('sinon')

const UserController = require('../../../server/controllers/UserController')
const Logger = require('../../../server/Logger')
const SocketAuthority = require('../../../server/SocketAuthority')

describe('UserController - delete', () => {
  beforeEach(() => {
    sinon.stub(Logger, 'error')
  })

  afterEach(() => {
    sinon.restore()
  })

  it('rejects deleting the root user by UUID', async () => {
    const rootUser = { id: 'root-uuid', isRoot: true, username: 'root' }
    const adminUser = { id: 'admin-uuid', isRoot: false, username: 'admin' }
    const fakeRes = { sendStatus: sinon.spy(), json: sinon.spy() }

    await UserController.delete({ user: adminUser, reqUser: rootUser, params: { id: rootUser.id } }, fakeRes)

    expect(fakeRes.sendStatus.calledWith(403)).to.be.true
    expect(fakeRes.json.called).to.be.false
  })
})

describe('UserController - non-admin access to their own account', () => {
  let res, user

  beforeEach(() => {
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
    sinon.stub(SocketAuthority, 'clientEmitter')
    res = { sendStatus: sinon.spy(), json: sinon.spy() }
    user = { id: 'u1', username: 'user', type: 'user', isActive: true, isAdminOrUp: false, permissions: {}, save: sinon.stub().resolves(), toOldJSONForBrowser: () => ({}) }
  })

  afterEach(() => {
    sinon.restore()
  })

  const update = (body) => UserController.update({ user, reqUser: user, params: { id: user.id }, body }, res)

  it('rejects every field except displayName, changing nothing', async () => {
    const bodies = [{ type: 'admin' }, { permissions: { accessAllLibraries: true } }, { librariesAccessible: ['x'] }, { itemTagsSelected: ['x'] }, { isActive: false }, { password: 'x' }, { username: 'x' }, { email: 'x@example.com' }, { newBooksEmail: true }, { displayName: 'ok', type: 'admin' }]
    for (const body of bodies) {
      res.sendStatus.resetHistory()
      await update(body)
      expect(res.sendStatus.calledWith(403), JSON.stringify(body)).to.be.true
    }
    expect(user.save.called).to.be.false
    expect(user.type).to.equal('user')
    expect(user.displayName).to.be.undefined
  })

  it('never logs a new password', async () => {
    const admin = { id: 'a1', username: 'admin', isAdminOrUp: true }
    const context = { auth: { localAuthStrategy: { hashPassword: async () => 'hashed' }, invalidateJwtSessionsForUser: async () => null } }
    await UserController.update.call(context, { user: admin, reqUser: user, params: { id: user.id }, body: { password: 'hunter2-secret' } }, res)
    expect(user.pash).to.equal('hashed')
    const logged = JSON.stringify([Logger.info, Logger.warn, Logger.error].flatMap((log) => log.args))
    expect(logged).to.include('password').and.not.include('hunter2-secret')
  })

  it('allows changing displayName', async () => {
    await update({ displayName: 'New Name' })
    expect(user.displayName).to.equal('New Name')
    expect(user.save.calledOnce).to.be.true
  })

  it('blocks other account routes in the middleware', async () => {
    for (const [method, path] of [['DELETE', '/users/u1'], ['PATCH', '/users/u1/openid-unlink'], ['PATCH', '/users/u2'], ['POST', '/users']]) {
      const next = sinon.spy()
      res.sendStatus.resetHistory()
      await UserController.middleware({ user, method, path, params: path === '/users' ? {} : { id: path.split('/')[2] } }, res, next)
      expect(res.sendStatus.calledWith(403), `${method} ${path}`).to.be.true
      expect(next.called).to.be.false
    }
  })
})
