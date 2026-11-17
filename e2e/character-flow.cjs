// Character Studio against the built server and a local OpenAI-compatible image provider.
const { chromium } = require('playwright')
const http = require('node:http')
const { deflateSync } = require('node:zlib')
const assert = require('node:assert/strict')

const BASE = process.env.HZC_URL || 'http://127.0.0.1:8788'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

function makeSolidPng(width, height) {
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let i = 8; i; i--) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    return value
  })
  const chunk = (type, body) => {
    const buf = Buffer.alloc(body.length + 12)
    buf.writeUInt32BE(body.length, 0)
    buf.write(type, 4, 4, 'ascii')
    body.copy(buf, 8)
    let crc = 0xffffffff
    for (let i = 4; i < buf.length - 4; i++) crc = crcTable[(crc ^ buf[i]) & 255] ^ (crc >>> 8)
    buf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, buf.length - 4)
    return buf
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const scanlines = Buffer.alloc(height * (1 + width * 3), 0x80)
  for (let y = 0; y < height; y++) scanlines[y * (1 + width * 3)] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const WIDE_PNG = makeSolidPng(6, 4)
const hits = []
const provider = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/images/generations') { res.writeHead(404).end(); return }
  let body = ''
  for await (const chunk of req) body += chunk
  hits.push(JSON.parse(body))
  const outPng = hits.length >= 4 ? WIDE_PNG : Buffer.concat([PNG, Buffer.alloc(hits.length, 7)])
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ data: [{ b64_json: outPng.toString('base64') }] }))
})

const api = async (method, url, body) => {
  const res = await fetch(BASE + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  assert(res.ok, `${method} ${url} returned ${res.status}`)
  return res.json()
}

;(async () => {
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    const profile = await api('POST', '/api/profiles', { name: 'Studio mock', kind: 'image', adapter: 'openai-compat', endpoint: `http://127.0.0.1:${provider.address().port}/v1`, model: 'nano-banana-2', defaults: { _imageRefs: 'json' } })
    const project = await api('POST', '/api/projects', { name: '角色工坊验收', graph: { version: 1, nodes: [], edges: [] } })
    const graph = async () => (await api('GET', `/api/projects/${project.id}`)).graph
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1480, height: 900 }, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(BASE)
    const t = (key) => page.getByTestId(key)
    const saved = () => page.waitForFunction(() => document.querySelector('[data-testid="save-state"]')?.textContent?.includes('已保存'))
    const confirm = () => t('confirm-run').click()
    const closeStudio = () => t('character-studio').waitFor({ state: 'hidden' })
    await saved()

    await t('rail-character-studio').click()
    await t('character-import-input').setInputFiles([
      { name: 'lin.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '林 星澜', description: '银灰长发与冰蓝夹克', creator_notes: 'PRIVATE_TEST_NOTE', first_mes: 'PRIVATE_CHAT' } })) },
      { name: 'ref.png', mimeType: 'image/png', buffer: PNG },
    ])
    await t('character-reference').waitFor()
    assert.equal(await t('character-name').inputValue(), '林 星澜')
    assert.match(await t('character-description').inputValue(), /银灰长发与冰蓝夹克/)

    // Repeated Escape must still go through the draft confirmation; the browser must not
    // close the native dialog while the application still considers the studio open.
    const studio = t('character-studio')
    const discardDraft = studio.getByRole('button', { name: '放弃编辑并关闭' })
    await t('character-name').focus()
    await page.keyboard.press('Escape')
    await discardDraft.waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await discardDraft.waitFor({ state: 'hidden' })
    await t('character-name').focus()
    await page.keyboard.press('Escape')
    await discardDraft.waitFor({ state: 'visible' })
    assert.equal(await studio.evaluate((dialog) => dialog.open), true)
    await studio.getByRole('button', { name: '继续编辑' }).click()
    assert.equal(await t('character-name').inputValue(), '林 星澜')

    await t('character-template-sci-fi').check()
    await t('character-output-turnaround').uncheck()
    await t('character-output-expressions').uncheck()
    await page.getByText('预览和编辑提示词', { exact: false }).click()
    await t('character-prompt-output').selectOption('sheet')
    const original = await t('character-prompt').inputValue()
    assert.match(original, /16:9/)
    await t('character-prompt').fill(`${original}\n保留左侧太阳穴的银色接口。`)
    await t('character-model').selectOption(profile.id)
    await t('character-generate').click()
    await closeStudio()
    assert.equal(hits.length, 0, 'model stays idle until normal run confirmation')
    await confirm()
    await t('toast').filter({ hasText: '运行完成' }).waitFor({ timeout: 20000 })
    assert.equal(hits.length, 1, 'reference image needs no anchor call')
    assert.match(hits[0].image, /^data:image\/png;base64,/)
    assert.match(hits[0].prompt, /保留左侧太阳穴的银色接口/)
    assert.doesNotMatch(hits[0].prompt, /PRIVATE_TEST_NOTE|PRIVATE_CHAT/)
    const firstGraph = await graph()
    const imported = firstGraph.nodes.find((n) => n.type === 'subject')
    assert.equal(imported.data.params.name, '林_星澜')
    assert.equal(imported.data.params.images.length, 1)
    assert.equal(firstGraph.edges.length, 1)
    assert.equal(firstGraph.edges[0].source, imported.id)
    assert.equal(firstGraph.edges[0].targetHandle, 'ref')

    // Text-only duplicate names get separate @handles. The new anchor runs by itself, then becomes
    // the reference for both the project subject and the requested view, even after a reload.
    await page.keyboard.press('/')
    await t('palette-input').fill('角色工坊')
    await t('palette-item-import:character').click()
    await t('character-name').fill('林 星澜')
    await t('character-description').fill('黑色短发、橙色夹克')
    await t('character-output-sheet').uncheck()
    await t('character-output-turnaround').uncheck()
    await t('character-generate').click()
    await closeStudio()
    await confirm()
    const more = t('toast-action').filter({ hasText: '出其余视图' })
    await more.waitFor({ timeout: 20000 })
    assert.equal(hits.length, 2)
    assert.equal(hits[1].image, undefined, 'the anchor is generated from text')
    await more.click()
    await confirm()
    await t('toast').filter({ hasText: '运行完成' }).waitFor({ timeout: 20000 })
    assert.equal(hits.length, 3)
    assert.equal(hits[2].image, `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(2, 7)]).toString('base64')}`)
    await saved()
    await page.reload()
    await saved()
    const secondGraph = await graph()
    const textSubject = secondGraph.nodes.find((n) => n.type === 'subject' && n.id !== imported.id)
    assert.equal(textSubject.data.params.name, '林_星澜_2')
    assert.equal(textSubject.data.params.images.length, 1)
    assert.equal(secondGraph.nodes.filter((n) => n.type === 'image-gen').length, 3)

    // Secondary editing: open Character Studio directly from the existing @林_星澜 subject,
    // refine its description, generate a 1×3 turnaround, then slice & backfill into @林_星澜.
    if ((await t('rail-library').getAttribute('aria-pressed')) === 'true') await t('rail-library').click()
    const focusNodeOnCanvas = async (label) => {
      await page.keyboard.press('/')
      await t('palette-input').fill(label)
      await page.locator('[data-testid^="palette-item-c:"]').filter({ hasText: label }).first().click()
    }
    await focusNodeOnCanvas('林 星澜')
    const subjectCard = page.locator(`.react-flow__node[data-id="${imported.id}"]`)
    await subjectCard.getByTestId('subject-character-studio').click()
    await studio.waitFor({ state: 'visible' })
    assert.equal(await t('character-target').inputValue(), imported.id)
    assert.equal(await t('character-name').inputValue(), '林 星澜')
    await t('character-description').fill('银灰长发与冰蓝夹克，新增星轨耳扣')
    await t('character-output-expressions').uncheck()
    await t('character-output-emotions').uncheck()
    await t('character-model').selectOption(profile.id)
    await t('character-generate').click()
    await closeStudio()
    await confirm()
    await t('toast').filter({ hasText: '运行完成' }).waitFor({ timeout: 20000 })
    assert.equal(hits.length, 4)
    assert.match(hits[3].prompt, /新增星轨耳扣/)

    await saved()
    const thirdGraph = await graph()
    assert.equal(thirdGraph.nodes.filter((n) => n.type === 'subject').length, 2, 'editing an existing subject must not duplicate it')
    const turnaroundNode = thirdGraph.nodes.find((n) => n.type === 'image-gen' && n.data.params?.characterSplitPreset === 'turnaround')
    assert(turnaroundNode, 'expected turnaround generation node with characterSplitPreset')

    const turnaroundDom = page.locator(`.react-flow__node[data-id="${turnaroundNode.id}"]`)
    await focusNodeOnCanvas('全身三视图')
    await turnaroundDom.locator('.nmedia').hover()
    await turnaroundDom.getByTestId('character-split').click()
    await t('toast').filter({ hasText: '已切分 3 张单图节点，并自动补入 @林_星澜 的 3 张参考图' }).waitFor({ timeout: 20000 })
    await saved()

    const fourthGraph = await graph()
    const expandedSubject = fourthGraph.nodes.find((n) => n.id === imported.id)
    assert.equal(expandedSubject.data.params.name, '林_星澜')
    assert.equal(expandedSubject.data.params.images.length, 4)
    const splitLabels = fourthGraph.nodes.filter((n) => n.type === 'image').map((n) => n.data.label)
    assert.deepEqual(splitLabels, [
      '@林_星澜 · 正面全身',
      '@林_星澜 · 侧面全身',
      '@林_星澜 · 背面全身',
    ])

    assert.deepEqual(errors, [])
    console.log('Character Studio: card import, prompt editing, confirmation, reference wiring, persistent identity anchor, secondary subject expansion, and turnaround split reuse passed')
  } finally {
    await browser?.close()
    provider.closeAllConnections()
    provider.close()
  }
})().catch((err) => { console.error(err); process.exitCode = 1 })
