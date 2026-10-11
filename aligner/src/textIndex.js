import { createRequire } from 'node:module'

import { JSDOM } from 'jsdom'

import { parseCfi } from './cfi.js'

const require = createRequire(import.meta.url)
// Same CFI code as the Bookfire client's reader (client/package-lock.json pins 0.3.93)
const EpubCFI = require('epubjs/lib/epubcfi').default

// epub.js reads these as globals
const { window } = new JSDOM('')
globalThis.Node ??= window.Node
globalThis.XPathResult ??= window.XPathResult

const SKIP_TAGS = new Set(['script', 'style', 'head', 'title'])
// Whitespace, soft hyphens and zero-width characters never take part in matching:
// the aligner's sentence text and the DOM disagree on spacing between blocks
const IGNORED = /[\s­​-‍⁠﻿]/u

/**
 * A chapter's body text with whitespace removed and lowercased, plus where each
 * character lives in the DOM, so a text match can become a CFI.
 */
export class TextIndex {
  /**
   * @param {Document} doc
   * @param {string} cfiBase
   */
  constructor(doc, cfiBase) {
    this.doc = doc
    this.cfiBase = cfiBase
    /** @type {Text[]} */
    this.nodes = []
    /** @type {number[]} node index for each char of `text` */
    this.charNode = []
    /** @type {number[]} offset within that node for each char of `text` */
    this.charOffset = []
    let text = ''

    const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, 4 /* SHOW_TEXT */)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (isSkipped(node)) continue
      const nodeIndex = this.nodes.push(node) - 1
      const data = node.data.normalize('NFC')
      // Offsets must point into the original node data, so walk it alongside
      let offset = 0
      for (const char of data) {
        if (!IGNORED.test(char)) {
          for (const lower of foldCase(char)) {
            text += lower
            this.charNode.push(nodeIndex)
            this.charOffset.push(offset)
          }
        }
        offset += char.length
      }
    }
    this.text = text
  }

  /**
   * Finds a text fragment directive (`:~:text=[prefix-,]start[,end]`).
   * The aligner emits the shortest fragment that is unique up to that point
   * in the chapter, so the first match at or after `from` is the right one.
   *
   * @param {string} fragment
   * @param {number} from position in `text` to search from
   * @returns {number} position of the first character of `start`, or -1
   */
  find(fragment, from = 0) {
    const parsed = parseTextFragment(fragment)
    if (!parsed) return -1
    const needle = parsed.prefix + parsed.start
    if (!parsed.start) return -1
    let at = this.text.indexOf(needle, from)
    if (at === -1 && from > 0) at = this.text.indexOf(needle)
    return at === -1 ? -1 : at + parsed.prefix.length
  }

  /**
   * epub.js CFI path (no offset) of every text node, in document order
   * @returns {string[]}
   */
  nodePaths() {
    return this.nodes.map((node) => {
      const range = this.doc.createRange()
      range.setStart(node, 0)
      range.collapse(true)
      return parseCfi(new EpubCFI(range, this.cfiBase).toString()).path
    })
  }

  /**
   * @param {number} position a position in `text`
   * @returns {{ node: number, offset: number }} index into `nodes` and offset in that node
   */
  locate(position) {
    return { node: this.charNode[position], offset: this.charOffset[position] }
  }

  /**
   * @param {number} position a position in `text`
   * @returns {string} an epub.js CFI for that character
   */
  cfiAt(position) {
    const node = this.nodes[this.charNode[position]]
    const range = this.doc.createRange()
    range.setStart(node, this.charOffset[position])
    range.collapse(true)
    return new EpubCFI(range, this.cfiBase).toString()
  }
}

/**
 * @param {string} fragment anything containing `:~:text=`
 * @returns {{ prefix: string, start: string, end: string } | null}
 */
export function parseTextFragment(fragment) {
  const at = fragment.indexOf(':~:text=')
  if (at === -1) return null
  const parts = fragment
    .slice(at + ':~:text='.length)
    .split('&')[0]
    .split(',')
  let prefix = ''
  if (parts.length > 1 && parts[0].endsWith('-')) prefix = parts.shift().slice(0, -1)
  if (parts.length > 1 && parts[parts.length - 1].startsWith('-')) parts.pop() // suffix
  return {
    prefix: normalize(decodeURIComponent(prefix)),
    start: normalize(decodeURIComponent(parts[0] ?? '')),
    end: normalize(decodeURIComponent(parts[1] ?? ''))
  }
}

/** @param {string} s */
function normalize(s) {
  let out = ''
  for (const char of s.normalize('NFC')) {
    if (!IGNORED.test(char)) out += foldCase(char)
  }
  return out
}

/** @param {string} char */
function foldCase(char) {
  return char.toLocaleLowerCase('en-US')
}

/** @param {Node} node */
function isSkipped(node) {
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (SKIP_TAGS.has(el.localName)) return true
  }
  return false
}
