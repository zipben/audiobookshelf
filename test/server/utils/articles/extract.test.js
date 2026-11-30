const { expect } = require('chai')
const { extractArticle, cleanByline, openingText } = require('../../../../server/utils/articles/extract')

const para = (n) => `<p>Paragraph ${n} of the essay talks at length about reading, attention, and the slow pleasure of a long argument that builds over many pages without interruption.</p>`

const page = `<!DOCTYPE html><html lang="en-US"><head>
<title>The Long Read | Example Mag</title>
<meta property="og:site_name" content="Example Mag">
<meta property="og:title" content="The Long Read">
<meta property="og:image" content="/img/lead.jpg">
<meta name="author" content="By Jane Writer">
<meta property="article:published_time" content="2026-11-10T12:00:00Z">
<script>window.tracker = 1</script>
</head><body>
<nav class="site-nav"><a href="/">Home</a><a href="/subscribe">Subscribe now!</a></nav>
<div class="ad-banner"><iframe src="https://ads.example.net/x"></iframe><p>BUY CHEAP WIDGETS TODAY</p></div>
<article>
<h1>The Long Read</h1>
${[1, 2, 3, 4, 5, 6].map(para).join('\n')}
<figure><img data-src="/img/photo.png" src="data:image/gif;base64,R0lGOD" alt="A photo"><figcaption>Caption</figcaption></figure>
<p>See <a href="/related" onclick="evil()">this related piece</a> and <a href="javascript:alert(1)">bad link</a>.</p>
<script>alert('x')</script>
</article>
<aside class="sidebar"><h3>Most popular</h3><ul><li>Clickbait one</li><li>Clickbait two</li></ul></aside>
<footer>Copyright Example Mag</footer>
</body></html>`

describe('articles/extract extractArticle', () => {
  const article = extractArticle(Buffer.from(page), 'https://www.example.com/2026/long-read', 'text/html; charset=utf-8')

  it('pulls metadata', () => {
    expect(article.title).to.equal('The Long Read')
    expect(article.siteName).to.equal('Example Mag')
    expect(article.byline).to.equal('Jane Writer')
    expect(article.publishedTime).to.equal('2026-11-10T12:00:00Z')
    expect(article.leadImage).to.equal('https://www.example.com/img/lead.jpg')
    expect(article.textLength).to.be.greaterThan(600)
  })

  it('keeps the body and drops ads, nav, scripts and unsafe attributes', () => {
    expect(article.contentHtml).to.contain('Paragraph 6 of the essay')
    expect(article.contentHtml).not.to.contain('WIDGETS')
    expect(article.contentHtml).not.to.contain('Subscribe now')
    expect(article.contentHtml).not.to.contain('<script')
    expect(article.contentHtml).not.to.contain('onclick')
    expect(article.contentHtml).not.to.contain('javascript:')
    expect(article.contentHtml).to.contain('href="https://www.example.com/related"')
  })

  it('resolves lazy-loaded images to absolute URLs', () => {
    expect(article.images).to.deep.equal(['https://www.example.com/img/photo.png'])
    expect(article.contentHtml).to.contain('<img src="https://www.example.com/img/photo.png" alt="A photo">')
  })

  it('returns null-ish text for pages with no article', () => {
    const empty = extractArticle('<html><body><p>Hi</p></body></html>', 'https://ex.com/', 'text/html')
    expect(!empty || empty.textLength < 200).to.equal(true)
  })

  it('joins article bodies split into same-class blocks around ads', () => {
    const split = `<!DOCTYPE html><html><head><title>Split Story</title></head><body><main>
<div class="post-content">${[1, 2].map(para).join('')}</div>
<div class="ad-wrapper"><div class="ad">ADVERTISEMENT</div></div>
<aside class="rail"><p>Most read: something else entirely</p></aside>
<div class="post-content">${[3, 4].map(para).join('')}</div>
<div class="ad-wrapper"><div class="ad">ADVERTISEMENT</div></div>
<div class="post-content">${[5, 6, 7].map(para).join('')}</div>
</main></body></html>`
    const result = extractArticle(split, 'https://ex.com/split', 'text/html')
    for (const n of [1, 2, 3, 4, 5, 6, 7]) expect(result.contentHtml).to.contain(`Paragraph ${n} of the essay`)
    expect(result.contentHtml).not.to.contain('ADVERTISEMENT')
  })

  it('cleanByline strips prefixes and rejects junk', () => {
    expect(cleanByline('By  Jane Writer | Staff')).to.equal('Jane Writer')
    expect(cleanByline('https://twitter.com/jane')).to.equal(null)
    expect(cleanByline('x'.repeat(100))).to.equal(null)
  })
})

describe('articles openingText', () => {
  it('takes the first paragraphs as plain text, skipping captions', () => {
    const html = '<figure><img src="a.jpg"/><figcaption>Photo credit</figcaption></figure><p>First <em>para</em>.</p><p>Second para.</p>'
    expect(openingText(html)).to.equal('First para.\n\nSecond para.')
  })

  it('cuts long text at a word boundary with an ellipsis', () => {
    const html = [1, 2, 3, 4, 5, 6, 7, 8].map(para).join('')
    const text = openingText(html, 300)
    expect(text.length).to.be.at.most(301)
    expect(text.endsWith('…')).to.equal(true)
    expect(text.startsWith('Paragraph 1 of the essay')).to.equal(true)
    expect(text).to.include('\n\nParagraph 2')
  })

  it('returns null for empty content', () => {
    expect(openingText('')).to.equal(null)
    expect(openingText('<p>  </p>')).to.equal(null)
  })
})
