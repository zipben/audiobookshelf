const { expect } = require('chai')
const { normalizeUrl, decodeText } = require('../../../../server/utils/articles/fetch')

describe('articles/fetch', () => {
  it('normalizeUrl strips tracking params and fragments', () => {
    expect(normalizeUrl(' https://ex.com/a?utm_source=x&id=5&fbclid=y#top ')).to.equal('https://ex.com/a?id=5')
  })
  it('normalizeUrl rejects non-http URLs', () => {
    expect(() => normalizeUrl('file:///etc/passwd')).to.throw(/http/)
    expect(() => normalizeUrl('not a url')).to.throw(/Invalid/)
    expect(() => normalizeUrl('')).to.throw(/required/)
  })
  it('decodeText honors header and XML declaration charsets', () => {
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]) // "café" in ISO-8859-1
    expect(decodeText(latin1, 'text/html; charset=ISO-8859-1')).to.equal('café')
    const xml = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="windows-1252"?><t>'), latin1, Buffer.from('</t>')])
    expect(decodeText(xml, 'application/xml')).to.contain('café')
    expect(decodeText(Buffer.from('café', 'utf8'), '')).to.equal('café')
  })
})
