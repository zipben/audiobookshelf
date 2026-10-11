const { expect } = require('chai')
const os = require('os')
const Path = require('path')
const fs = require('fs')
const { parseDocument } = require('htmlparser2')
const Archiver = require('../../../server/libs/archiver')
const { parseCfi, sourceIndexForSteps, stepsForNode, estimateKindleLocation, cfiForKindleLocation, BYTES_PER_LOCATION } = require('../../../server/utils/kindleLocation')

const CHAPTER = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head>
<body><section><p>First sentence.</p><p><em>Inline</em> text after it.</p></section></body></html>`

function textAt(cfi) {
  const doc = parseDocument(CHAPTER, { xmlMode: true, withStartIndices: true, withEndIndices: true })
  const { steps, offset } = parseCfi(cfi)
  const index = sourceIndexForSteps(doc, steps, offset, CHAPTER)
  return index === null ? null : CHAPTER.slice(index, index + 6)
}

describe('kindleLocation', () => {
  describe('parseCfi', () => {
    it('splits a point CFI into spine index, chapter steps and offset', () => {
      expect(parseCfi('epubcfi(/6/22[chap1]!/4/2/6/1:5)')).to.deep.equal({ spineIndex: 10, steps: [4, 2, 6, 1], offset: 5 })
    })

    it('resolves a range CFI to its start', () => {
      expect(parseCfi('epubcfi(/6/22!/4/2/6,/1:5,/1:40)')).to.deep.equal({ spineIndex: 10, steps: [4, 2, 6, 1], offset: 5 })
    })

    it('rejects anything that is not a CFI', () => {
      expect(parseCfi('page 12')).to.be.null
      expect(parseCfi(12)).to.be.null
    })
  })

  describe('sourceIndexForSteps', () => {
    it('finds text by element and text steps from the root element', () => {
      expect(textAt('epubcfi(/6/2!/4/2/2/1:6)')).to.equal('senten')
    })

    it('counts text nodes among text nodes only, as epub.js does', () => {
      // The text after <em> is the first text child of the <p>
      expect(textAt('epubcfi(/6/2!/4/2/4/1:1)')).to.equal('text a')
    })

    it('steps over encoded entities in the text', () => {
      const source = '<html><body><p>Tom &amp; Jerry ran</p></body></html>'
      const doc = parseDocument(source, { xmlMode: true, withStartIndices: true, withEndIndices: true })
      // Offset 8 of "Tom & Jerry ran" is "rry"
      const index = sourceIndexForSteps(doc, [2, 2, 1], 8, source)
      expect(source.slice(index, index + 3)).to.equal('rry')
    })

    it('places an element step at the element', () => {
      expect(textAt('epubcfi(/6/2!/4/2/4)')).to.equal('<p><em')
    })

    it('returns null for a step that does not exist', () => {
      expect(textAt('epubcfi(/6/2!/4/2/40/1:0)')).to.be.null
    })
  })

  describe('stepsForNode', () => {
    it('is the inverse of sourceIndexForSteps', () => {
      const doc = parseDocument(CHAPTER, { xmlMode: true, withStartIndices: true, withEndIndices: true })
      const texts = []
      const walk = (node) => (node.children || []).forEach((child) => (child.type === 'text' ? texts.push(child) : walk(child)))
      walk(doc)
      for (const text of texts.filter((t) => t.parent.type !== 'root')) {
        expect(sourceIndexForSteps(doc, stepsForNode(text), 0, CHAPTER)).to.equal(text.startIndex)
      }
    })
  })

  describe('cfiForKindleLocation', () => {
    let tmpDir
    let epubPath

    const paragraph = (n) => `<p>Paragraph ${n} &amp; some words to give the chapter a realistic amount of text in it.</p>\n`
    const chapter = (title, count) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head>
<body><h1>${title}</h1>\n${Array.from({ length: count }, (_, i) => paragraph(i)).join('')}</body></html>`

    before(async () => {
      tmpDir = fs.mkdtempSync(Path.join(os.tmpdir(), 'kindle-loc-'))
      epubPath = Path.join(tmpDir, 'book.epub')
      const opf = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest>
<item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>
<item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>
</manifest><spine><itemref idref="c1" id="ir1"/><itemref idref="c2"/></spine></package>`
      await new Promise((resolve, reject) => {
        const output = fs.createWriteStream(epubPath)
        const archive = Archiver('zip')
        output.on('close', resolve)
        archive.on('error', reject)
        archive.pipe(output)
        archive.append('application/epub+zip', { name: 'mimetype' })
        archive.append('<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>', { name: 'META-INF/container.xml' })
        archive.append(opf, { name: 'OEBPS/content.opf' })
        archive.append(chapter('One', 30), { name: 'OEBPS/text/c1.xhtml' })
        archive.append(chapter('Two', 50), { name: 'OEBPS/text/c2.xhtml' })
        archive.finalize()
      })
    })

    after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    it('uses the package and spine steps epub.js writes', async () => {
      const { cfi } = await cfiForKindleLocation(epubPath, 1)
      expect(cfi).to.match(/^epubcfi\(\/6\/2\[ir1\]!\/4\//)
    })

    it('round trips with estimateKindleLocation across the book', async () => {
      const { total } = await cfiForKindleLocation(epubPath, 1)
      expect(total).to.be.greaterThan(40)
      for (let location = 1; location <= total; location += 3) {
        const result = await cfiForKindleLocation(epubPath, location)
        const estimate = await estimateKindleLocation(epubPath, result.cfi)
        // A location inside markup lands on the next text, a few bytes later at most
        expect(estimate.location, `location ${location} -> ${result.cfi}`).to.be.within(location, location + 1)
      }
    })

    it('jumps into the second chapter past its byte boundary', async () => {
      const { total } = await cfiForKindleLocation(epubPath, 1)
      const { cfi } = await cfiForKindleLocation(epubPath, total - 2)
      expect(cfi).to.match(/^epubcfi\(\/6\/4!/)
    })

    it('clamps out of range locations', async () => {
      const { total } = await cfiForKindleLocation(epubPath, 1)
      expect((await cfiForKindleLocation(epubPath, total + 1000)).location).to.equal(total)
      expect((await cfiForKindleLocation(epubPath, 0)).location).to.equal(1)
      expect(BYTES_PER_LOCATION).to.equal(150)
    })
  })
})
