import { describe, expect, it } from 'vitest'
import { decodeText, documentKind, documentTitle, normalizeDocumentText, wordXmlToText } from './index'

describe('documents dropped on the canvas', () => {
  it('knows which files are documents', () => {
    expect(documentKind({ name: '剧本.DOCX' })).toBe('docx')
    expect(documentKind({ name: 'list.csv' })).toBe('csv')
    expect(documentKind({ name: 'a.md' })).toBe('text')
    expect(documentKind({ name: 'x', type: 'text/plain' })).toBe('text')
    expect(documentKind({ name: 'old.doc' })).toBeUndefined()
    expect(documentKind({ name: 'a.png', type: 'image/png' })).toBeUndefined()
  })

  it('decodes UTF-8 (with or without BOM), UTF-16 and GB18030', () => {
    const enc = new TextEncoder()
    expect(decodeText(enc.encode('第一场：雨夜'))).toBe('第一场：雨夜')
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('猫')]))).toBe('猫')
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x2b, 0x73]))).toBe('猫')
    // "第一场" in GBK
    expect(decodeText(new Uint8Array([0xb5, 0xda, 0xd2, 0xbb, 0xb3, 0xa1]))).toBe('第一场')
  })

  it('normalizes line endings, trailing spaces and blank runs', () => {
    expect(normalizeDocumentText('\uFEFFa  \r\nb\r\n\r\n\r\n\r\nc\t\n')).toBe('a\nb\n\nc')
  })

  it('reads a Word body: paragraphs, breaks, tabs, tables; no deleted text or field codes', () => {
    const xml = '<w:document><w:body>'
      + '<w:p><w:r><w:t>第一场</w:t></w:r><w:r><w:br/><w:t xml:space="preserve">雨夜 &amp; 霓虹</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>旁白</w:t><w:tab/><w:t>「你好」</w:t></w:r><w:r><w:delText>删掉的</w:delText></w:r><w:r><w:instrText>PAGE</w:instrText></w:r></w:p>'
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>镜头</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>时长</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:p><w:r><w:t>1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>5s</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '<w:p/><w:p/><w:p/><w:p><w:r><w:t>&#x5B8C;&#23436;</w:t></w:r></w:p>'
      + '</w:body></w:document>'
    expect(wordXmlToText(xml)).toBe('第一场\n雨夜 & 霓虹\n旁白\t「你好」\n镜头\t时长\n1\t5s\n\n完完')
  })

  it('titles a node after the file, else its first line', () => {
    expect(documentTitle('C:\\docs\\短剧 第1集.docx', 'x')).toBe('短剧 第1集')
    expect(documentTitle('', '# 标题\n正文')).toBe('标题')
    expect(documentTitle('', '')).toBe('导入的文档')
  })
})
