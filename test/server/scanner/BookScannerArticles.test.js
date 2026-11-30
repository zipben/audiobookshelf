const { expect } = require('chai')
const BookScanner = require('../../../server/scanner/BookScanner')

function handlerFor(relPath, isFile = false, articlesLibrary = true) {
  const bookMetadata = { title: 'orig', authors: [], series: [{ name: 'x' }], publisher: undefined }
  const libraryItemData = {
    relPath,
    isFile,
    setBookMetadataFromFilenames: (md) => {
      md.title = 'from-default'
    }
  }
  const handler = new BookScanner.constructor.BookMetadataSourceHandler(bookMetadata, [], null, libraryItemData, null, null, { articlesLibrary })
  handler.folderStructure()
  return bookMetadata
}

describe('BookScanner articles folder structure', () => {
  it('maps Site/Author/Title', () => {
    const md = handlerFor('The Atlantic/Jane Writer/The Long Read')
    expect(md).to.deep.include({ title: 'The Long Read', publisher: 'The Atlantic', authors: ['Jane Writer'], series: [] })
  })
  it('maps Site/Title with the site as author', () => {
    const md = handlerFor('Essays/On Walking')
    expect(md).to.deep.include({ title: 'On Walking', publisher: 'Essays', authors: ['Essays'] })
  })
  it('strips the extension for single-file items', () => {
    expect(handlerFor('Essays/Some Author/on-walking.pdf', true).title).to.equal('on-walking')
  })
  it('falls back to the normal parser for other libraries', () => {
    expect(handlerFor('A/B/C', false, false).title).to.equal('from-default')
  })
})
