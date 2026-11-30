const { expect } = require('chai')
const { parseFeed } = require('../../../../server/utils/articles/feed')

describe('articles/feed parseFeed', () => {
  it('parses RSS 2.0 with content:encoded, dc:creator and guid fallbacks', async () => {
    const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>Essay Blog</title><link>https://blog.example.com/</link>
<item><title>First</title><link>https://blog.example.com/first</link><guid isPermaLink="false">id-1</guid>
<pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate><dc:creator>Jane Writer</dc:creator>
<description>Short</description><content:encoded><![CDATA[<p>Full text</p>]]></content:encoded></item>
<item><title>Second</title><link>/second</link><description>Only description</description></item>
<item><title>No link or content</title></item>
</channel></rss>`
    const feed = await parseFeed(xml, 'https://blog.example.com/feed')
    expect(feed.title).to.equal('Essay Blog')
    expect(feed.siteUrl).to.equal('https://blog.example.com/')
    expect(feed.entries).to.have.length(2)
    expect(feed.entries[0]).to.deep.include({ guid: 'id-1', link: 'https://blog.example.com/first', title: 'First', author: 'Jane Writer', contentHtml: '<p>Full text</p>' })
    expect(feed.entries[0].published).to.equal('2026-11-02T10:00:00.000Z')
    expect(feed.entries[1].link).to.equal('https://blog.example.com/second')
    expect(feed.entries[1].guid).to.equal('https://blog.example.com/second')
    expect(feed.entries[1].contentHtml).to.equal('Only description')
  })

  it('parses Atom feeds using the alternate link', async () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Site</title>
<link rel="self" href="https://atom.example.org/feed.xml"/><link href="https://atom.example.org/"/>
<entry><id>tag:atom.example.org,2026:1</id><title type="html">Post &amp; Title</title>
<link rel="alternate" type="text/html" href="https://atom.example.org/posts/1"/><link rel="replies" href="https://atom.example.org/posts/1#c"/>
<published>2026-11-20T08:00:00Z</published><author><name>Sam Author</name></author>
<content type="html">&lt;p&gt;Hello&lt;/p&gt;</content></entry>
</feed>`
    const feed = await parseFeed(xml, 'https://atom.example.org/feed.xml')
    expect(feed.title).to.equal('Atom Site')
    expect(feed.siteUrl).to.equal('https://atom.example.org/')
    expect(feed.entries).to.have.length(1)
    expect(feed.entries[0]).to.deep.include({ guid: 'tag:atom.example.org,2026:1', link: 'https://atom.example.org/posts/1', title: 'Post & Title', author: 'Sam Author', contentHtml: '<p>Hello</p>', published: '2026-11-20T08:00:00.000Z' })
  })

  it('parses RSS 1.0 (RDF)', async () => {
    const xml = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">
<channel rdf:about="https://r.example.net/"><title>RDF Feed</title><link>https://r.example.net/</link></channel>
<item rdf:about="https://r.example.net/a"><title>A</title><link>https://r.example.net/a</link></item>
</rdf:RDF>`
    const feed = await parseFeed(xml)
    expect(feed.title).to.equal('RDF Feed')
    expect(feed.entries[0]).to.deep.include({ link: 'https://r.example.net/a', guid: 'https://r.example.net/a' })
  })

  it('returns null for HTML pages', async () => {
    expect(await parseFeed('<html><body>hi</body></html>')).to.equal(null)
  })
})
