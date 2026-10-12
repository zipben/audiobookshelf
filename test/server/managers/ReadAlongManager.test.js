const { expect } = require('chai')
const sinon = require('sinon')
const ReadAlongManagerInstance = require('../../../server/managers/ReadAlongManager')
const SocketAuthority = require('../../../server/SocketAuthority')

const ReadAlongManager = ReadAlongManagerInstance.constructor

// Chapter 1 (spine /6/22) has three narrated sentences, a sentence the narrator skipped,
// then chapter 2 (/6/24). The second paragraph is <p><em>Sentence three.</em> text after</p>:
// epub.js calls the text after the <em> `/1`, so its path sorts before the <em>'s text as a
// string even though it comes after it in the book. `nodes` gives the real order.
const NODES = {
  '/6/22!/4/2/2/1': 0,
  '/6/22!/4/2/4/2/1': 1,
  '/6/22!/4/2/4/1': 2,
  '/6/22!/4/2/6/1': 3,
  '/6/24!/4/2/2/1': 4
}
// Chapter 2 is one long paragraph of 300 four-second sentences, so it spans many pages
const CHAPTER_2 = Array.from({ length: 300 }, (_, i) => ({ t: 600 + i * 4, e: 604 + i * 4, c: `epubcfi(/6/24!/4/2/2/1:${i * 50})`, k: [4, i * 50] }))
const ANCHORS = [
  { t: 30, e: 34, c: 'epubcfi(/6/22!/4/2/2/1:0)', k: [0, 0] },
  { t: 34, e: 40, c: 'epubcfi(/6/22!/4/2/2/1:80)', k: [0, 80] },
  { t: 40, e: 45, c: 'epubcfi(/6/22!/4/2/4/2/1:0)', k: [1, 0] },
  { t: null, e: null, c: 'epubcfi(/6/22!/4/2/6/1:0)', k: [3, 0] },
  ...CHAPTER_2
]

function loadedMap() {
  const anchors = ANCHORS.map((a) => ({ ...a }))
  return {
    map: { duration: 2000, anchors, nodes: NODES },
    byPosition: anchors,
    byTime: anchors.filter((a) => a.t != null).sort((a, b) => a.t - b.t),
    sortedPaths: Object.keys(NODES).sort()
  }
}

describe('ReadAlongManager', () => {
  let manager
  let loaded

  beforeEach(() => {
    manager = new ReadAlongManager()
    loaded = loadedMap()
  })

  afterEach(() => {
    sinon.restore()
  })

  describe('loadMap', () => {
    const Path = require('path')
    const os = require('os')
    const fs = require('fs')
    let dir

    beforeEach(() => {
      dir = fs.mkdtempSync(Path.join(os.tmpdir(), 'readalong-'))
      global.MetadataPath = dir
      fs.mkdirSync(Path.join(dir, 'readalong', 'abc'), { recursive: true })
      fs.writeFileSync(Path.join(dir, 'readalong', 'abc', 'map.json'), JSON.stringify({ duration: 2000, anchors: ANCHORS, nodes: NODES }))
    })

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true })
    })

    it('reads map.json from the metadata folder and indexes it', async () => {
      const loaded = await manager.loadMap('abc')
      expect(loaded.byPosition).to.have.length(ANCHORS.length)
      expect(loaded.byTime).to.have.length(ANCHORS.length - 1)
      expect(loaded.sortedPaths).to.have.length(Object.keys(NODES).length)
      expect(await manager.loadMap('abc')).to.equal(loaded)
    })

    it('returns null when the map is not there yet', async () => {
      expect(await manager.loadMap('missing')).to.be.null
    })
  })

  describe('anchorForTime', () => {
    it('returns the sentence being narrated', () => {
      expect(manager.anchorForTime(loaded, 35).t).to.equal(34)
    })

    it('returns null before the first sentence (intro)', () => {
      expect(manager.anchorForTime(loaded, 10)).to.be.null
    })

    it('returns null in a long stretch of audio with no text (credits, music)', () => {
      expect(manager.anchorForTime(loaded, 300)).to.be.null
      expect(manager.anchorForTime(loaded, 1900)).to.be.null
    })
  })

  describe('anchorForCfi', () => {
    it('finds the sentence a page starts in, including range CFIs', () => {
      const found = manager.anchorForCfi(loaded, 'epubcfi(/6/22!/4/2/2,/1:90,/1:120)')
      expect(found.index).to.equal(1)
    })

    it('orders text after an inline element by the node table, not the CFI string', () => {
      // Text after the <em> is `/1` in epub.js terms but follows the <em>'s sentence
      const found = manager.anchorForCfi(loaded, 'epubcfi(/6/22!/4/2/4/1:3)')
      expect(found.index).to.equal(2)
    })

    it('places a CFI that points at an element at its first text node', () => {
      expect(manager.anchorForCfi(loaded, 'epubcfi(/6/24!/4/2)').anchor.t).to.equal(600)
      expect(manager.anchorForCfi(loaded, 'epubcfi(/6/24)').anchor.t).to.equal(600)
    })

    it('ignores id assertions', () => {
      const found = manager.anchorForCfi(loaded, 'epubcfi(/6/24[chap2]!/4/2[body]/2/1:5)')
      expect(found.anchor.t).to.equal(600)
    })

    it('returns null for a sentence the narrator skipped', () => {
      expect(manager.anchorForCfi(loaded, 'epubcfi(/6/22!/4/2/6/1:3)')).to.be.null
    })

    it('returns null for something that is not a CFI', () => {
      expect(manager.anchorForCfi(loaded, 'page 12')).to.be.null
    })
  })

  describe('onProgressUpdated', () => {
    const link = { audioLibraryItemId: 'audio-item', ebookLibraryItemId: 'ebook-item', status: 'ready', contentKey: 'abc' }
    let user
    let progressByMediaId

    beforeEach(() => {
      manager.linksByItemId.set('audio-item', link)
      manager.linksByItemId.set('ebook-item', link)
      manager.mediaIdByItemId.set('audio-item', 'audio-book')
      manager.mediaIdByItemId.set('ebook-item', 'ebook-book')
      sinon.stub(manager, 'loadMap').resolves(loaded)
      sinon.stub(SocketAuthority, 'clientEmitter')
      progressByMediaId = {}
      const saved = { extraData: {}, changed: sinon.spy(), save: sinon.stub().resolves(), getOldMediaProgress: () => ({}) }
      user = {
        id: 'user',
        getMediaProgress: (mediaId) => progressByMediaId[mediaId] || null,
        createUpdateMediaProgressFromPayload: sinon.stub().resolves({ mediaProgress: saved })
      }
    })

    it('moves the ebook to the sentence being narrated', async () => {
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 41 })
      const [update, options] = user.createUpdateMediaProgressFromPayload.firstCall.args
      expect(update.libraryItemId).to.equal('ebook-item')
      expect(update.ebookLocation).to.equal('epubcfi(/6/22!/4/2/4/2/1:0)')
      expect(options).to.deep.equal({ readAlongSync: true })
    })

    it('leaves the reader alone while the narrated sentence is on the page being read', async () => {
      progressByMediaId['ebook-book'] = { ebookLocation: 'epubcfi(/6/24!/4/2/2/1:0)', updatedAt: new Date(0) }
      // 50 sentences into the page: inside a two-page spread
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 801 })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('turns the reader to the page once the narration has moved past it', async () => {
      progressByMediaId['ebook-book'] = { ebookLocation: 'epubcfi(/6/24!/4/2/2/1:0)', updatedAt: new Date(0) }
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 1201 })
      const [update] = user.createUpdateMediaProgressFromPayload.firstCall.args
      expect(update.ebookLocation).to.equal('epubcfi(/6/24!/4/2/2/1:7500)')
    })

    it('moves the audio to the sentence at the top of the page', async () => {
      progressByMediaId['audio-book'] = { currentTime: 0, duration: 2000, updatedAt: new Date(0) }
      await manager.onProgressUpdated(user, 'ebook-item', { libraryItemId: 'ebook-item', ebookLocation: 'epubcfi(/6/24!/4/2/2/1:0)' })
      const [update] = user.createUpdateMediaProgressFromPayload.firstCall.args
      expect(update).to.include({ libraryItemId: 'audio-item', currentTime: 600, duration: 2000 })
    })

    it('leaves the audio alone when it is already on the page being read', async () => {
      progressByMediaId['audio-book'] = { currentTime: 42, duration: 1000, updatedAt: new Date(0) }
      await manager.onProgressUpdated(user, 'ebook-item', { libraryItemId: 'ebook-item', ebookLocation: 'epubcfi(/6/22!/4/2/2/1:0)' })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('does not move a finished book', async () => {
      progressByMediaId['ebook-book'] = { isFinished: true, updatedAt: new Date(0) }
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 41 })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('does not let an older offline session overwrite newer reading', async () => {
      progressByMediaId['ebook-book'] = { ebookLocation: 'epubcfi(/6/24!/4/2/2/1:0)', updatedAt: new Date('2026-10-10T12:00:00Z') }
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 41, lastUpdate: new Date('2026-10-09T12:00:00Z').valueOf() })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('does nothing during an intro', async () => {
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 5 })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('does nothing while the link is still aligning', async () => {
      manager.linksByItemId.set('audio-item', { ...link, status: 'aligning' })
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 41 })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('ignores ebook-style updates on the audiobook and audio-style updates on the ebook', async () => {
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', ebookLocation: 'epubcfi(/6/22!/4/2/2/1:0)' })
      await manager.onProgressUpdated(user, 'ebook-item', { libraryItemId: 'ebook-item', currentTime: 41 })
      expect(user.createUpdateMediaProgressFromPayload.called).to.be.false
    })

    it('remembers the previous position for undo and tags the socket event', async () => {
      progressByMediaId['ebook-book'] = { ebookLocation: 'epubcfi(/6/24!/4/2/2/1:10000)', updatedAt: new Date(0) }
      await manager.onProgressUpdated(user, 'audio-item', { libraryItemId: 'audio-item', currentTime: 41 })
      const { mediaProgress } = await user.createUpdateMediaProgressFromPayload.firstCall.returnValue
      expect(mediaProgress.extraData.readAlongPrev.ebookLocation).to.equal('epubcfi(/6/24!/4/2/2/1:10000)')
      expect(SocketAuthority.clientEmitter.firstCall.args[2].readAlongSync).to.be.true
    })
  })

  describe('getCardInfo', () => {
    it('names the other format for each side of a link', () => {
      const link = { id: 'l1', audioLibraryItemId: 'audio-item', ebookLibraryItemId: 'ebook-item', status: 'ready' }
      manager.linksByItemId.set('audio-item', link)
      manager.linksByItemId.set('ebook-item', link)
      expect(manager.getCardInfo('audio-item')).to.deep.equal({ partner: 'ebook', status: 'ready' })
      expect(manager.getCardInfo('ebook-item')).to.deep.equal({ partner: 'audiobook', status: 'ready' })
      expect(manager.getCardInfo('other-item')).to.be.null
    })

    it('marks an item linked with itself', () => {
      manager.linksByItemId.set('both', { id: 'l2', audioLibraryItemId: 'both', ebookLibraryItemId: 'both', status: 'aligning' })
      expect(manager.getCardInfo('both')).to.deep.equal({ partner: 'self', status: 'aligning' })
    })
  })

  describe('queue limit', () => {
    const Database = require('../../../server/Database')
    const item = (id, audio) => ({
      id,
      mediaType: 'book',
      media: {
        title: id,
        hasAudioTracks: audio,
        includedAudioFiles: audio ? [{ ino: id, metadata: { size: 1, mtimeMs: 1, path: `/a/${id}.m4b` } }] : [],
        ebookFile: audio ? null : { ino: id, ebookFormat: 'epub', metadata: { size: 1, mtimeMs: 1, path: `/e/${id}.epub` } }
      }
    })

    beforeEach(() => {
      global.MetadataPath = '/nonexistent-readalong-test'
      for (let i = 0; i < 5; i++) manager.linksByItemId.set(`q${i}`, { id: `l${i}`, audioLibraryItemId: `q${i}`, ebookLibraryItemId: `q${i}`, status: i % 2 ? 'queued' : 'aligning', createdAt: i })
      sinon.stub(Database, 'libraryItemModel').value({ getExpandedById: async (id) => item(id, id.startsWith('audio')) })
    })

    it('lists queued and aligning links oldest first', () => {
      manager.linksByItemId.set('done', { id: 'l9', audioLibraryItemId: 'done', ebookLibraryItemId: 'done', status: 'ready', createdAt: 0 })
      expect(manager.getQueue().map((l) => l.id)).to.deep.equal(['l0', 'l1', 'l2', 'l3', 'l4'])
      expect(manager.isQueueFull()).to.equal(true)
    })

    it('refuses a new link that needs aligning while the queue is full', async () => {
      const create = sinon.stub()
      sinon.stub(Database, 'readAlongLinkModel').value({ create })
      const result = await manager.link('audio1', 'ebook1', { id: 'u', username: 'admin' })
      expect(result.statusCode).to.equal(429)
      expect(create.called).to.equal(false)
    })

    it('still links books whose alignment already exists', async () => {
      const link = { id: 'new', audioLibraryItemId: 'audio1', ebookLibraryItemId: 'ebook1', status: 'queued' }
      sinon.stub(Database, 'readAlongLinkModel').value({ create: sinon.stub().resolves(link) })
      sinon.stub(manager, 'getMapPath').returns(__filename)
      sinon.stub(manager, 'cacheLink').resolves()
      sinon.stub(manager, 'emitItemUpdates')
      sinon.stub(manager, 'submit').resolves()
      const result = await manager.link('audio1', 'ebook1', { id: 'u', username: 'admin' })
      expect(result.link).to.equal(link)
    })
  })

  describe('pausing the aligner', () => {
    it('reports paused, or null when the aligner cannot be reached', async () => {
      const request = sinon.stub(manager, 'alignerRequest')
      request.withArgs('/health').resolves({ ok: true, paused: true })
      expect(await manager.getAlignerPaused()).to.equal(true)
      request.withArgs('/health').rejects(new Error('ECONNREFUSED'))
      expect(await manager.getAlignerPaused()).to.equal(null)
    })

    it('pauses and resumes, telling admins', async () => {
      const request = sinon.stub(manager, 'alignerRequest')
      request.withArgs('/pause').resolves({ paused: true })
      request.withArgs('/resume').resolves({ paused: false })
      const emit = sinon.stub(SocketAuthority, 'adminEmitter')
      expect(await manager.setAlignerPaused(true)).to.equal(true)
      expect(request.firstCall.args[1]).to.deep.equal({ method: 'POST' })
      expect(await manager.setAlignerPaused(false)).to.equal(false)
      expect(emit.args).to.deep.equal([
        ['readalong_paused', { paused: true }],
        ['readalong_paused', { paused: false }]
      ])
    })

    it('fails on an aligner too old to pause', async () => {
      sinon.stub(manager, 'alignerRequest').resolves(null)
      const emit = sinon.stub(SocketAuthority, 'adminEmitter')
      let error
      await manager.setAlignerPaused(true).catch((e) => (error = e))
      expect(error).to.be.an('error')
      expect(emit.called).to.equal(false)
    })
  })
})
