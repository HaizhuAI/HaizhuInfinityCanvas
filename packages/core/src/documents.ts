/**
 * Documents dropped on the canvas (rc.23, the idea from BeefTV's script import): a script or a list
 * becomes a node instead of being refused. `.txt` / `.md` / `.docx` → a text node titled after the
 * file; `.csv` → a batch node (first column). Plain text is read as UTF-8, or as GB18030 when it isn't
 * valid UTF-8 (Chinese text saved by older Windows editors); Word files are read from their
 * `word/document.xml` (paragraphs, line breaks, tabs and table cells; deleted revisions left out).
 */

export type DocumentKind = 'text' | 'docx' | 'csv'
export const DOCUMENT_ACCEPT = '.txt,.md,.markdown,.docx,.csv,text/plain,text/markdown,text/csv'
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
/** documents larger than this are refused (a script, not a book) */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024

/** what kind of document a file is; undefined for anything else (old .doc included) */
export function documentKind(f: { name: string; type?: string }): DocumentKind | undefined {
  const name = f.name.toLowerCase(), type = (f.type ?? '').toLowerCase()
  if (name.endsWith('.docx') || type === DOCX_MIME) return 'docx'
  if (name.endsWith('.csv') || type === 'text/csv') return 'csv'
  if (/\.(txt|md|markdown)$/.test(name) || type === 'text/plain' || type === 'text/markdown') return 'text'
  return undefined
}

/** text from bytes: BOM first, then UTF-8 if it is valid, else GB18030 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body) } catch { /* not UTF-8 */ }
  try { return new TextDecoder('gb18030').decode(body) } catch { return new TextDecoder('utf-8').decode(body) }
}

/** one line ending, no trailing spaces, at most one blank line between paragraphs */
export function normalizeDocumentText(raw: string): string {
  return raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t\f\v]+$/, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: ' ' }
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/** the text of a Word document's `word/document.xml` */
export function wordXmlToText(xml: string): string {
  const body = xml
    // text that was deleted with tracked changes, and field codes, are not part of what the page shows
    .replace(/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/g, '')
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '')
    // a table row becomes one line, its cells separated by tabs
    .replace(/<\/w:p>\s*(?=<\/w:tc>)/g, '')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/\t(?=\s*<\/w:tr>)/g, '')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
    .replace(/<w:p\b[^>]*\/>/g, '\n') // an empty paragraph is a blank line
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
  return normalizeDocumentText(decodeEntities(body))
}

/** a node title: the file name without its extension, else the first line */
export function documentTitle(fileName: string, text: string): string {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.(txt|md|markdown|docx|csv)$/i, '').trim()
  if (base) return base.slice(0, 40)
  const first = text.split('\n').map((l) => l.replace(/^#{1,6}\s*/, '').trim()).find(Boolean)
  return first ? first.slice(0, 40) : '导入的文档'
}
