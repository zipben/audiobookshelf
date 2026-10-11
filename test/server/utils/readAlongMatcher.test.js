const { expect } = require('chai')
const { findReadAlongMatches, titleVariants, surnames, partNumbers } = require('../../../server/utils/readAlongMatcher')

const audio = (id, title, authorNames, hasEpub = false) => ({ id, title, authorNames, hasAudio: true, hasEpub })
const epub = (id, title, authorNames) => ({ id, title, authorNames, hasAudio: false, hasEpub: true })

describe('readAlongMatcher', () => {
  it('cleans titles and authors', () => {
    expect(titleVariants('The Eye of the Bedlam Bride: Dungeon Crawler Carl Book 6')).to.deep.equal(['eye of the bedlam bride dungeon crawler carl book 6', 'eye of the bedlam bride'])
    expect(titleVariants('Spinning Silver (Unabridged)')).to.deep.equal(['spinning silver'])
    expect(surnames('Emily Brontë, GraphicAudio, Unknown')).to.deep.equal(['bronte'])
    expect(partNumbers('Chaos Queen [03-01] Blood Requiem')).to.equal('3 1')
  })

  it('matches by title and author, ignoring subtitles and spelling slips', () => {
    const results = findReadAlongMatches(
      [
        audio('a1', 'Spinning Silver (Unabridged)', 'Naomi Novik'),
        epub('e1', 'Spinning Silver: A Novel', 'Naomi Novik'),
        audio('a2', 'The Picture of Dorian Gray', 'Oscar Wilde'),
        epub('e2', 'The picture of Dorian Grey', 'Oscar Wilde'),
        epub('e3', 'Uprooted', 'Naomi Novik')
      ],
      () => false
    )
    expect(results.map((r) => [r.id, r.matches.map((m) => m.id)])).to.deep.equal([
      ['a1', ['e1']],
      ['a2', ['e2']]
    ])
  })

  it('rejects other authors, short titles with no author, and different parts', () => {
    const results = findReadAlongMatches(
      [
        audio('a1', 'Legacy', 'Steve White'),
        epub('e1', 'Legacy', 'Someone Else'),
        audio('a2', 'Siege', 'Michael Wolff'),
        epub('e2', 'The Siege', 'Unknown'),
        audio('a3', 'Chaos Queen [03-01] Blood Requiem', 'GraphicAudio'),
        epub('e3', 'Chaos Queen [03] Blood Requiem [02]', 'GraphicAudio')
      ],
      () => false
    )
    expect(results).to.deep.equal([])
  })

  it('accepts a long exact title when an author is missing', () => {
    const results = findReadAlongMatches([audio('a1', 'The Unsettling of America', 'Wendell Berry'), epub('e1', 'The Unsettling of America', '')], () => false)
    expect(results[0].matches[0].id).to.equal('e1')
  })

  it('offers the item itself first and skips linked books', () => {
    const results = findReadAlongMatches(
      [audio('a1', 'Dune', 'Frank Herbert', true), epub('e1', 'Dune', 'Frank Herbert'), epub('e2', 'Dune', 'Frank Herbert'), audio('a2', 'Dune', 'Frank Herbert')],
      (id) => id === 'e2' || id === 'a2'
    )
    expect(results.map((r) => [r.id, r.matches.map((m) => m.id)])).to.deep.equal([['a1', ['a1', 'e1']]])
  })
})
