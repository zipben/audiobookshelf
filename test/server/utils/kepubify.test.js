const { expect } = require('chai')
const os = require('os')
const Path = require('path')
const fs = require('fs')

describe('kepubify', () => {
  let tmpRoot
  let stubPath
  let countPath
  let kepubify
  let originalMetadataPath

  before(() => {
    tmpRoot = fs.mkdtempSync(Path.join(os.tmpdir(), 'kepubify-test-'))
    countPath = Path.join(tmpRoot, 'calls')
    // Stub binary: `kepubify -o <out> -- <in>` copies input to output and counts calls
    stubPath = Path.join(tmpRoot, 'kepubify-stub')
    fs.writeFileSync(stubPath, `#!/bin/sh\necho x >> "${countPath}"\nsleep 0.2\ncp "$4" "$2"\n`, { mode: 0o755 })
    process.env.KEPUBIFY_PATH = stubPath
    delete require.cache[require.resolve('../../../server/utils/kepubify')]
    kepubify = require('../../../server/utils/kepubify')
    originalMetadataPath = global.MetadataPath
    global.MetadataPath = Path.join(tmpRoot, 'metadata')
  })

  after(() => {
    global.MetadataPath = originalMetadataPath
    delete process.env.KEPUBIFY_PATH
    delete require.cache[require.resolve('../../../server/utils/kepubify')]
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  function makeEbook(name, content, mtimeMs) {
    const path = Path.join(tmpRoot, name)
    fs.writeFileSync(path, content)
    return { ino: '123', ebookFormat: 'epub', metadata: { path, size: content.length, mtimeMs } }
  }

  const calls = () => (fs.existsSync(countPath) ? fs.readFileSync(countPath, 'utf8').trim().split('\n').length : 0)

  it('converts once, caches, and shares concurrent requests', async () => {
    const ebook = makeEbook('a.epub', 'epub-v1', 1000)
    const [p1, p2] = await Promise.all([kepubify.getKepub('item1', ebook), kepubify.getKepub('item1', ebook)])
    expect(p1).to.equal(p2)
    expect(p1.endsWith('.kepub.epub')).to.be.true
    expect(fs.readFileSync(p1, 'utf8')).to.equal('epub-v1')
    expect(calls()).to.equal(1)

    await kepubify.getKepub('item1', ebook)
    expect(calls()).to.equal(1)
  })

  it('reconverts and drops the stale cache entry when the source changes', async () => {
    const before = calls()
    const oldPath = Path.join(global.MetadataPath, 'cache', 'kepub', kepubify.getCacheFilename('item1', { ino: '123', metadata: { size: 7, mtimeMs: 1000 } }))
    expect(fs.existsSync(oldPath)).to.be.true

    const ebook = makeEbook('a.epub', 'epub-v2!', 2000)
    const newPath = await kepubify.getKepub('item1', ebook)
    expect(calls()).to.equal(before + 1)
    expect(fs.readFileSync(newPath, 'utf8')).to.equal('epub-v2!')
    expect(fs.existsSync(oldPath)).to.be.false
  })

  it('rejects and leaves no temp files when conversion fails', async () => {
    const ebook = { ino: '9', ebookFormat: 'epub', metadata: { path: Path.join(tmpRoot, 'missing.epub'), size: 1, mtimeMs: 1 } }
    let error = null
    await kepubify.getKepub('item2', ebook).catch((e) => (error = e))
    expect(error).to.be.an('error')
    const leftovers = fs.readdirSync(Path.join(global.MetadataPath, 'cache', 'kepub')).filter((n) => n.includes('item2'))
    expect(leftovers).to.deep.equal([])
  })
})
