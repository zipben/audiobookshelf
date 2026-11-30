const { expect } = require('chai')
const os = require('os')
const Path = require('path')
const fs = require('fs')
const StreamZip = require('../../../../server/libs/nodeStreamZip')
const { xmlToJSON } = require('../../../../server/utils/index')
const { buildEpub, buildSidecarOpf, fragmentToXhtml } = require('../../../../server/utils/articles/epub')
const { parseOpfMetadataXML } = require('../../../../server/utils/parsers/parseOpfMetadata')

describe('articles/epub', () => {
  it('fragmentToXhtml produces well-formed XHTML and maps images', async () => {
    const map = new Map([['https://x/a.jpg', 'images/img1.jpg']])
    const xhtml = fragmentToXhtml('<p>A&nbsp;B &amp; <br> C</p><img src="https://x/a.jpg" alt="a"><img src="https://x/missing.jpg">', map)
    expect(xhtml).to.contain('<br />')
    expect(xhtml).to.contain('src="images/img1.jpg"')
    expect(xhtml).not.to.contain('missing.jpg')
    expect(await xmlToJSON(`<div>${xhtml}</div>`)).to.not.equal(null)
  })

  it('buildEpub writes a valid container with mimetype stored first', async () => {
    const buffer = await buildEpub({
      uid: 'urn:uuid:1234',
      title: 'Ampersands & <Angles>',
      author: 'Jane Writer',
      publisher: 'Example Mag',
      date: '2026-11-10T12:00:00Z',
      description: 'An essay',
      sourceUrl: 'https://example.com/a?b=1&c=2',
      bodyXhtml: fragmentToXhtml('<p>Hello</p><img src="u" alt="">', new Map([['u', 'images/img1.png']])),
      images: [{ href: 'images/img1.png', data: Buffer.from('png'), mediaType: 'image/png' }],
      cover: { data: Buffer.from('jpg'), mediaType: 'image/jpeg', ext: 'jpg' }
    })
    // Local file header of the first entry: name at offset 30, compression method at offset 8
    expect(buffer.readUInt32LE(0)).to.equal(0x04034b50)
    expect(buffer.readUInt16LE(8)).to.equal(0)
    expect(buffer.subarray(30, 38).toString()).to.equal('mimetype')
    expect(buffer.subarray(38, 58).toString()).to.equal('application/epub+zip')

    const tmp = Path.join(os.tmpdir(), `epub-test-${process.pid}.epub`)
    fs.writeFileSync(tmp, buffer)
    const zip = new StreamZip.async({ file: tmp })
    try {
      const names = Object.keys(await zip.entries())
      expect(names).to.include.members(['META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/article.xhtml', 'OEBPS/images/img1.png', 'OEBPS/cover.jpg'])
      for (const name of ['META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/article.xhtml']) {
        const xml = (await zip.entryData(name)).toString('utf8')
        expect(await xmlToJSON(xml), name).to.not.equal(null)
      }
      const opf = await parseOpfMetadataXML((await zip.entryData('OEBPS/content.opf')).toString('utf8'))
      expect(opf.title).to.equal('Ampersands & <Angles>')
      expect(opf.authors).to.deep.equal(['Jane Writer'])
      expect(opf.publisher).to.equal('Example Mag')
    } finally {
      await zip.close()
      fs.unlinkSync(tmp)
    }
  })

  it('buildSidecarOpf is read by the OPF scanner', async () => {
    const opf = await parseOpfMetadataXML(buildSidecarOpf({ title: 'T', author: 'A', publisher: 'Site', date: '2026-11-10', seriesName: 'Feed Name', sourceUrl: 'https://s/x' }))
    expect(opf.title).to.equal('T')
    expect(opf.authors).to.deep.equal(['A'])
    expect(opf.publisher).to.equal('Site')
    expect(opf.publishedYear).to.equal('2026')
    expect(opf.series).to.deep.equal([{ name: 'Feed Name', sequence: null }])
    expect(opf.tags).to.deep.equal(['Article'])
    expect(opf.description).to.contain('https://s/x')
  })
})
