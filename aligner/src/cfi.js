/**
 * Splits an epub.js CFI into the path of the node it points at and the
 * character offset inside it.
 *
 * epub.js numbers text nodes among text nodes only (the first text node after
 * an element is still `/1`), so a CFI string alone does not say what comes
 * first. Positions are compared through the map's node table instead, which
 * gives every node path its place in reading order.
 *
 * Point CFIs (`epubcfi(/6/22!/4/2/6/1:5)`) and range CFIs
 * (`epubcfi(/6/22!/4/2/6,/1:5,/1:40)`) both resolve to the start position.
 * Id assertions (`[chap01]`) are dropped.
 *
 * @param {string} cfi
 * @returns {{ path: string, offset: number } | null} path like `/6/22!/4/2/6/1`
 */
export function parseCfi(cfi) {
  const match = /^epubcfi\((.*)\)$/.exec(String(cfi || '').trim())
  if (!match) return null
  const parts = match[1].replace(/\[[^\]]*\]/g, '').split(',')
  const full = parts.length >= 3 ? parts[0] + parts[1] : parts[0]
  const offsetMatch = /:(\d+)$/.exec(full)
  const path = offsetMatch ? full.slice(0, offsetMatch.index) : full
  if (!/^(\/\d+)+(!(\/\d+)*)?$/.test(path)) return null
  return { path, offset: offsetMatch ? Number(offsetMatch[1]) : 0 }
}
