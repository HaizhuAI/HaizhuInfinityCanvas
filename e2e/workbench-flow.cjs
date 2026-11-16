// E2E for v1.0.0-rc.23 (ideas from running BeefTV side by side): documents dropped on the canvas,
// the cost on a node before running, swapping first / last frame, the wheel setting, downloading the
// selected results as one ZIP, an agent's change shown with 定位 / 撤销, and the diagnostics bundle.
//   HZC_URL=http://127.0.0.1:8788 node e2e/workbench-flow.cjs      (server on a FRESH data dir)
const { chromium } = require('playwright')
const path = require('node:path')
const assert = require('node:assert/strict')
const { inflateRawSync } = require('node:zlib')

const BASE = process.env.HZC_URL || 'http://127.0.0.1:8788'
const OUT = process.env.HZC_E2E_OUT || process.cwd()
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

/** a minimal .docx: a ZIP (stored) with word/document.xml */
function docx(xml) {
  const files = [['[Content_Types].xml', Buffer.from('<Types/>')], ['word/document.xml', Buffer.from(xml)]]
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const parts = [], central = []
  let off = 0
  for (const [name, data] of files) {
    const n = Buffer.from(name), h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc(data), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc(data), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42)
    parts.push(h, n, data); central.push(c, n); off += 30 + n.length + data.length
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16)
  return Buffer.concat([...parts, cd, end])
}

/** names in a ZIP (central directory) */
function zipNames(buf) {
  const names = []
  let p = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(p + 10)
  p = buf.readUInt32LE(p + 16)
  for (let i = 0; i < count; i++) {
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32)
    names.push(buf.subarray(p + 46, p + 46 + nlen).toString('utf8'))
    p += 46 + nlen + elen + clen
  }
  void inflateRawSync
  return names
}

let failShot
const api = async (m, u, b, h = {}) => (await fetch(BASE + u, { method: m, headers: { 'content-type': 'application/json', ...h }, body: b && JSON.stringify(b) })).json()

;(async () => {
  await api('POST', '/api/profiles', { name: '视频', kind: 'video', adapter: 'fal', endpoint: 'http://127.0.0.1:9/fal', model: 'fal-ai/v', apiKey: 'k', cost: { amount: 2, currency: 'CNY' } })
  const browser = await chromium.launch()
  const ctx = await browser.newContext({ viewport: { width: 1700, height: 1300 }, acceptDownloads: true })
  const page = await ctx.newPage()
  failShot = () => page.screenshot({ path: path.join(OUT, 'workbench-fail.png') }).catch(() => {})
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()) })
  await page.goto(BASE + '/')
  await page.waitForSelector('[data-testid="save-state"]:has-text("已保存")')

  // drop files on the canvas: a Word script, a text file in GBK, a CSV and a picture
  async function drop(files, x, y) {
    const dt = await page.evaluateHandle((fs) => {
      const d = new DataTransfer()
      for (const f of fs) d.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }))
      return d
    }, files.map((f) => ({ name: f.name, type: f.type, bytes: [...f.data] })))
    await page.dispatchEvent('.react-flow__pane', 'drop', { dataTransfer: dt, clientX: x, clientY: y })
  }
  const gbk = Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xb3, 0xa1, 0x0d, 0x0a, 0xd3, 0xea, 0xd2, 0xb9]) // 第一场\r\n雨夜
  // the pane starts right of the left panel: drop near its left edge so the new nodes stay in view
  const pane = await page.locator('.react-flow__pane').boundingBox()
  await drop([
    { name: '提示词.csv', type: 'text/csv', data: Buffer.from('prompt,备注\n海边灯塔,封面\n"雨夜, 霓虹",内页\n') },
    { name: '短剧第一集.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: docx('<w:document><w:body><w:p><w:r><w:t>第一场 雨夜</w:t></w:r></w:p><w:p><w:r><w:t>旁白：</w:t><w:tab/><w:t>你好</w:t></w:r></w:p></w:body></w:document>') },
    { name: '旧稿.txt', type: 'text/plain', data: gbk },
  ], pane.x + 40, pane.y + 40)
  await page.waitForSelector('[data-testid="node-batch"]')
  await drop([{ name: 'pic.png', type: 'image/png', data: PNG }], pane.x + 40, pane.y + 470)
  await page.waitForSelector('[data-testid="node-image"]')
  // nothing that was dropped overlaps anything else
  const boxes = await page.locator('.react-flow__node').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } }))
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'dropped nodes overlap')
  await page.waitForSelector('[data-testid="node-batch"] [data-testid="batch-count"]:has-text("2 条")')
  const texts = await page.locator('[data-testid="node-text"] textarea').evaluateAll((els) => els.map((e) => e.value))
  assert.deepEqual(texts.sort(), ['第一场 雨夜\n旁白：\t你好', '第一场\n雨夜'].sort())
  assert.ok(await page.locator('[data-testid="node-text"] .ntitle:has-text("短剧第一集")').count())
  assert.equal(await page.locator('[data-testid="node-batch"] .ntitle').innerText(), '提示词')
  console.log('1 dropped .csv / .docx / GBK .txt / .png: a 2-entry batch, two text nodes, an image node; none overlap')

  // cost on the node before running; first / last frame swap
  await page.dragAndDrop('[data-testid="profile-视频"]', '.react-flow__pane', { targetPosition: { x: 480, y: 470 } })
  await page.waitForSelector('[data-testid="node-video-gen"] [data-testid="node-cost"]:has-text("预计 ¥2")')
  const handle = (t, id, kind) => page.locator(`.react-flow__node:has([data-testid="node-${t}"]) .react-flow__handle[data-handleid="${id}"].${kind}`).first()
  async function connect(a, b) {
    const ab = await a.boundingBox(), bb = await b.boundingBox()
    await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2); await page.mouse.down()
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 12 }); await page.mouse.up()
  }
  await connect(handle('image', 'out', 'source'), handle('video-gen', 'first', 'target'))
  await page.click('[data-testid="node-video-gen"] [data-testid="swap-frames"]:has-text("改为尾帧")')
  await page.waitForSelector('[data-testid="node-video-gen"] [data-testid="swap-frames"]:has-text("改为首帧")')
  // wired to the batch, the cost multiplies by its entries
  await connect(handle('batch', 'out', 'source'), handle('video-gen', 'prompt', 'target'))
  await page.waitForSelector('[data-testid="node-video-gen"] [data-testid="node-cost"]:has-text("预计 ¥4（2 条）")')
  console.log('2 the video node showed 预计 ¥2, then ¥4 for 2 entries; its frame moved from 首帧 to 尾帧 and back')

  // the wheel: zoom by default, pan when switched (remembered)
  assert.equal(await page.getAttribute('[data-testid="wheel-mode"]', 'data-wheel'), 'zoom')
  const zoomOf = () => page.evaluate(() => new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.react-flow__viewport')).transform).a)
  const z0 = await zoomOf()
  await page.mouse.move(800, 500); await page.mouse.wheel(0, -300); await page.waitForTimeout(400)
  assert.notEqual(await zoomOf(), z0, 'wheel zooms')
  await page.click('[data-testid="wheel-mode"]')
  const z1 = await zoomOf()
  await page.mouse.wheel(0, 300); await page.waitForTimeout(400)
  assert.equal(await zoomOf(), z1, 'wheel pans now')
  assert.equal(await page.evaluate(() => localStorage.getItem('hzc.wheel')), 'pan')
  console.log('3 wheel: zoomed by default, panned after switching (remembered)')

  // download the selected results as one ZIP (an input picture and a text node)
  // back to everything in view (the wheel test zoomed in)
  await page.click('[data-testid="wheel-mode"]')
  await page.keyboard.press('Shift+Digit1'); await page.waitForTimeout(600)
  await page.click('[data-testid="save-state"]')
  await page.waitForSelector('[data-testid="save-state"]:has-text("已保存")')
  await page.locator('[data-testid="node-image"] .ntitle').click()
  await page.locator('[data-testid="node-text"] .ntitle').first().click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="download-selection"]')])
  const zipPath = path.join(OUT, 'selected-results.zip')
  await dl.saveAs(zipPath)
  assert.match(dl.suggestedFilename(), /-结果\.zip$/)
  const names = zipNames(require('node:fs').readFileSync(zipPath))
  assert.equal(names.at(-1), '清单.csv')
  // reading order: the text node (top) first, then the picture; a label ending in .png isn't given .png twice
  assert.equal(names.length, 3, names.join(','))
  assert.match(names[0], /^01_.+\.txt$/)
  assert.equal(names[1], '02_pic.png')
  console.log('4 downloaded the selection as one ZIP:', names.join(' '))

  // an agent edits the canvas over MCP: the top bar says who and what, 定位 selects, 撤销 takes it back
  const { token } = await api('POST', '/api/agent-access', { action: 'enable' })
  const projectId = (await api('GET', '/api/projects'))[0].id
  const mcp = (method, params) => api('POST', '/mcp', { jsonrpc: '2.0', id: Math.random(), method, params }, { authorization: `Bearer ${token}` })
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '3' } })
  await mcp('tools/call', { name: 'add_nodes', arguments: { project_id: projectId, nodes: [{ key: 'a', type: 'text', text: 'Agent 写的一' }, { key: 'b', type: 'text', text: 'Agent 写的二' }] } })
  await page.waitForSelector('[data-testid="agent-change"]:has-text("Claude Code")')
  assert.match(await page.locator('[data-testid="agent-change"]').innerText(), /添加了 2 个节点/)
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="node-text"] textarea')].some((t) => t.value === 'Agent 写的二'))
  await page.click('[data-testid="agent-change-locate"]')
  assert.equal(await page.locator('.react-flow__node.selected').count(), 2)
  await page.screenshot({ path: path.join(OUT, 'canvas-agent-change.png') })
  await page.click('[data-testid="agent-change-undo"]')
  await page.waitForSelector('[data-testid="agent-change"]', { state: 'detached' })
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-testid="node-text"] textarea')].some((t) => t.value.startsWith('Agent 写的')))
  assert.equal(await page.locator('[data-testid="node-text"]').count(), 2, 'the two dropped documents stay')
  console.log('5 agent change: "Claude Code：添加了 2 个节点", 定位 selected them, 撤销 removed only them')

  // diagnostics bundle from 设置 → 关于
  await page.click('[data-testid="open-settings"]')
  await page.click('[data-testid="settings-tab-about"]')
  const [diag] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="download-diagnostics"]')])
  const diagPath = path.join(OUT, 'diagnostics.zip')
  await diag.saveAs(diagPath)
  const diagBytes = require('node:fs').readFileSync(diagPath)
  assert.deepEqual(zipNames(diagBytes), ['README.txt', 'manifest.json', 'profiles.json', 'jobs.jsonl'])
  assert.ok(!diagBytes.includes(Buffer.from(token)), 'no agent key in the bundle')
  console.log('6 diagnostics bundle downloaded from 设置 → 关于 (README, manifest, profiles, jobs; no keys)')

  assert.deepEqual(errors, [])
  await browser.close()
  console.log('workbench-flow OK')
})().catch(async (e) => { console.error(e); await failShot?.(); process.exit(1) })
