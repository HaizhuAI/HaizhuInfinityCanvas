// E2E for rc.21 「画布体验」 (ideas from BeefTV). Needs FFmpeg (makes a short WebM for the hover preview).
//  1. 多选工具条: Ctrl A → align left / undo / align top / space evenly, each one undo step
//  2. 整理所选: with two nodes selected only those two move
//  3. 选择 / 抓手: V draws a selection box with a left drag, H pans; the choice is remembered
//  4. 背景网格: lines → dots → none
//  5. 悬停预览: resting on a video plays its first seconds muted; leaving stops it
//  6. 版本记录: delete everything → restore the version kept before the deletion → undo → restore again;
//     keep a named version; download one as JSON
//   HZC_URL=http://127.0.0.1:8788 node e2e/canvas-flow.cjs      (server on a FRESH data dir)
const { chromium } = require('playwright')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const BASE = process.env.HZC_URL || 'http://127.0.0.1:8788'
const OUT = process.env.HZC_E2E_OUT || process.cwd()
const api = async (m, u, b) => (await fetch(BASE + u, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json()
const upload = async (bytes, mime, name) => (await fetch(`${BASE}/api/assets`, { method: 'POST', headers: { 'content-type': mime, 'x-file-name': name }, body: bytes })).json()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  // a 5-second VP8 clip (the bundled Chromium plays WebM)
  const tmp = mkdtempSync(path.join(tmpdir(), 'hzc-canvas-'))
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:duration=5:rate=25', '-c:v', 'libvpx', '-b:v', '300k', path.join(tmp, 'clip.webm')])
  const clip = await upload(readFileSync(path.join(tmp, 'clip.webm')), 'video/webm', 'clip.webm')
  rmSync(tmp, { recursive: true, force: true })

  const text = (id, x, y, t) => ({ id, type: 'text', position: { x, y }, data: { label: id.toUpperCase(), text: t } })
  const project = await api('POST', '/api/projects', { name: '画布体验', graph: { version: 1, edges: [], nodes: [
    text('a', 0, 0, '开场：清晨的码头'), text('b', 520, 160, '主角登场'), text('c', 1040, 60, '转场'),
    { id: 'v', type: 'video', position: { x: 0, y: 520 }, data: { label: '参考片', assetId: clip.id, mime: 'video/webm' } },
  ] } })
  const graph = async () => (await api('GET', `/api/projects/${project.id}`)).graph
  const pos = async () => Object.fromEntries((await graph()).nodes.map((n) => [n.id, n.position]))
  /** wait until the saved canvas satisfies `pred` */
  const until = async (pred, what) => {
    for (let i = 0; i < 60; i++) { const g = await graph(); if (pred(g)) return g; await sleep(250) }
    throw new Error(`timed out: ${what}`)
  }

  const browser = await chromium.launch()
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark', acceptDownloads: true })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()) })
  await page.addInitScript(() => { try { localStorage.setItem('hzc.composer', 'off'); localStorage.setItem('hzc.inspector', 'off') } catch { /* blocked */ } })
  await page.goto(BASE + '/')
  await page.waitForSelector('.react-flow__node[data-id="v"]')
  const node = (id) => page.locator(`.react-flow__node[data-id="${id}"]`)
  const pane = page.locator('.react-flow__pane')
  const clickPane = async () => { const b = await pane.boundingBox(); await page.mouse.click(b.x + 40, b.y + b.height - 120) }

  // 1. align and space the selection
  await clickPane()
  await page.keyboard.press('Control+a')
  const bar = page.locator('[data-testid="selection-bar"]')
  await bar.waitFor()
  assert.match(await bar.textContent(), /4 个节点/)
  await page.click('[data-testid="arrange-left"]')
  let g = await until((g) => g.nodes.every((n) => n.position.x === 0), 'align left')
  console.log('1a 左对齐: every x is 0')
  await page.screenshot({ path: OUT + '/canvas-selection-bar.png' })
  await page.keyboard.press('Control+z')
  g = await until((g) => g.nodes.find((n) => n.id === 'c').position.x === 1040, 'undo align')
  console.log('1b 撤销: back where they were')
  await page.click('[data-testid="arrange-top"]')
  await until((g) => g.nodes.every((n) => n.position.y === 0), 'align top')
  await page.click('[data-testid="arrange-hspace"]')
  g = await until((g) => { const xs = g.nodes.map((n) => n.position.x).sort((p, q) => p - q); return xs[0] === 0 && new Set(xs).size === 4 }, 'space evenly')
  // left edges march right with equal gaps between the boxes (nodes have their measured widths)
  console.log('1c 顶对齐 + 水平等距:', g.nodes.map((n) => `${n.id}@${n.position.x}`).join(' '))

  // 2. tidy only the selection
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z')
  await until((g) => g.nodes.find((n) => n.id === 'b').position.y === 160, 'undo twice')
  const before = await pos()
  await clickPane()
  await node('a').click({ position: { x: 20, y: 12 } })
  await node('c').click({ modifiers: ['Control'], position: { x: 20, y: 12 } })
  await bar.waitFor()
  assert.match(await bar.textContent(), /2 个节点/)
  await page.click('[data-testid="tidy-selection"]')
  const after = await until((g) => g.nodes.find((n) => n.id === 'c').position.x !== 1040, 'tidy selection').then((g) => Object.fromEntries(g.nodes.map((n) => [n.id, n.position])))
  assert.deepEqual(after.b, before.b)
  assert.deepEqual(after.v, before.v)
  assert.deepEqual(after.a, before.a) // the first column stays where the selection starts
  console.log('2 整理所选: only C moved, next to A; B and the video stayed put')

  // 3. select / hand
  await clickPane()
  assert.equal(await page.getAttribute('[data-testid="tool-hand"]', 'aria-checked'), 'true')
  await page.keyboard.press('v')
  assert.equal(await page.getAttribute('[data-testid="tool-select"]', 'aria-checked'), 'true')
  const ba = await node('a').boundingBox(), bb = await node('b').boundingBox()
  await page.mouse.move(Math.min(ba.x, bb.x) - 30, Math.min(ba.y, bb.y) - 30)
  await page.mouse.down()
  await page.mouse.move(Math.max(ba.x + 60, bb.x + 60), Math.max(ba.y + 60, bb.y + 60), { steps: 8 })
  await page.mouse.up()
  await bar.waitFor()
  const boxed = await page.locator('.react-flow__node.selected').evaluateAll((els) => els.map((e) => e.dataset.id).sort())
  assert.ok(boxed.includes('a') && boxed.includes('b') && !boxed.includes('v'), `box selected ${boxed}`)
  console.log('3a 选择工具: a left drag boxed', boxed.join(', '))
  await page.screenshot({ path: OUT + '/canvas-select-tool.png' })
  await clickPane()
  await page.keyboard.press('h')
  assert.equal(await page.getAttribute('[data-testid="tool-hand"]', 'aria-checked'), 'true')
  await page.click('[data-testid="tool-select"]')
  assert.equal(await page.evaluate(() => localStorage.getItem('hzc.tool')), 'select')
  await page.click('[data-testid="tool-hand"]')
  console.log('3b 抓手 (H) and the toolbar switch; the choice is remembered')

  // 4. background grid
  const grid = page.locator('[data-testid="grid-style"]')
  assert.equal(await grid.getAttribute('data-grid'), 'lines')
  await grid.click()
  assert.equal(await grid.getAttribute('data-grid'), 'dots')
  assert.equal(await page.locator('.react-flow__background circle').count() > 0, true)
  await page.screenshot({ path: OUT + '/canvas-grid-dots.png' })
  await grid.click()
  assert.equal(await page.locator('.react-flow__background').count(), 0)
  await grid.click()
  assert.equal(await grid.getAttribute('data-grid'), 'lines')
  console.log('4 背景: lines → dots → none → lines')

  // 5. hover preview
  await page.click('[data-testid="fit-view"]')
  await sleep(400)
  const video = node('v').locator('video')
  await video.evaluate((v) => new Promise((r) => (v.readyState >= 1 ? r() : v.addEventListener('loadedmetadata', () => r(), { once: true }))))
  const vb = await video.boundingBox()
  await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 3)
  await page.waitForFunction(() => { const v = document.querySelector('.react-flow__node[data-id="v"] video'); return v && !v.paused && v.muted && v.currentTime > 0.2 }, null, { timeout: 5000 })
    .catch(async (e) => { console.error(await video.evaluate((v) => ({ paused: v.paused, muted: v.muted, t: v.currentTime, rs: v.readyState, err: v.error?.code }))); await page.screenshot({ path: OUT + '/canvas-hover-fail.png' }); throw e })
  console.log('5a 悬停: playing, muted')
  await page.mouse.move(vb.x + vb.width + 300, vb.y - 200)
  await page.waitForFunction(() => { const v = document.querySelector('.react-flow__node[data-id="v"] video'); return v.paused && v.currentTime === 0 && !v.muted }, null, { timeout: 3000 })
  console.log('5b 移开: stopped, back to the start, sound setting as before')

  // 6. version history
  await clickPane()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
  await until((g) => g.nodes.length === 0, 'delete all')
  await page.click('[data-testid="open-history"]')
  await page.waitForSelector('[data-testid="history-item"]')
  const items = page.locator('[data-testid="history-item"]')
  assert.match(await items.first().textContent(), /删除前/)
  assert.match(await items.first().textContent(), /4 个节点/)
  await page.waitForSelector('[data-testid="history-preview"] .hp-node')
  assert.equal(await page.locator('[data-testid="history-preview"] .hp-node').count(), 4)
  assert.match(await page.textContent('[data-testid="history-diff"]'), /找回 4 个已删除的节点/)
  await sleep(500) // let the panel finish fading in
  await page.screenshot({ path: OUT + '/canvas-history.png' })
  await page.click('[data-testid="history-restore"]')
  await page.click('[data-testid="history-restore-confirm"]')
  await page.waitForSelector('[data-testid="history"]', { state: 'detached' })
  await page.waitForSelector('.react-flow__node[data-id="v"]')
  assert.equal((await graph()).nodes.length, 4)
  console.log('6a 恢复「删除前」: the four nodes are back')
  await page.click('[data-testid="toast"] button:has-text("撤销")')
  await page.waitForSelector('.react-flow__node[data-id="v"]', { state: 'detached' })
  assert.equal((await graph()).nodes.length, 0)
  console.log('6b 撤销恢复: empty again')
  await page.click('[data-testid="open-history"]')
  await page.waitForSelector('[data-testid="history-item"]')
  const reasons = await items.allTextContents()
  assert.ok(reasons.some((t) => /恢复前备份/.test(t)), reasons.join(' | '))
  await items.filter({ hasText: '删除前' }).first().click()
  await page.click('[data-testid="history-restore"]')
  await page.click('[data-testid="history-restore-confirm"]')
  await page.waitForSelector('.react-flow__node[data-id="v"]')
  await page.click('[data-testid="open-history"]')
  await page.waitForSelector('[data-testid="history-item"]')
  await page.click('[data-testid="history-keep"]')
  await page.fill('[data-testid="history-name"]', '定稿前')
  await page.click('[data-testid="history-keep-confirm"]')
  await page.waitForSelector('[data-testid="history-item"]:has-text("定稿前")')
  assert.match(await page.textContent('[data-testid="history-diff"]'), /和现在的画布相同/)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="history-download"]')])
  assert.match(dl.suggestedFilename(), /^画布体验-\d{8}-\d{4}\.haizhu\.json$/)
  const file = JSON.parse(readFileSync(await dl.path(), 'utf8'))
  assert.equal(file.format, 'haizhu-canvas')
  assert.equal(file.graph.nodes.length, 4)
  await page.screenshot({ path: OUT + '/canvas-history-named.png' })
  console.log('6c 保存当前版本「定稿前」, downloaded as', dl.suggestedFilename())
  await page.keyboard.press('Escape')

  assert.deepEqual(errors, [])
  await browser.close()
  console.log('canvas-flow: all passed')
})().catch((e) => { console.error(e); process.exit(1) })
