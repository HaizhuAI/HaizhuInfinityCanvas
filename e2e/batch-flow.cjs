// E2E for v1.0.0-rc.22 批量与复核: a batch node of lines → image generation (once per line) → preview;
// the cost dialog counts each entry, results carry their entry, a new line runs alone, review mode
// tags results with the keyboard, a file batch, and two batches crossed or paired.
// Starts its own mock OpenAI-compatible server (images + chat).
//   HZC_URL=http://127.0.0.1:8788 node e2e/batch-flow.cjs      (server on a FRESH data dir)
const { chromium } = require('playwright')
const http = require('node:http')
const path = require('node:path')
const assert = require('node:assert/strict')

const BASE = process.env.HZC_URL || 'http://127.0.0.1:8788'
const OUT = process.env.HZC_E2E_OUT || process.cwd()
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

const prompts = []
const chats = []
function startMock() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const json = body ? JSON.parse(body) : undefined
        const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
        if (req.url === '/v1/images/generations') {
          prompts.push(json.prompt)
          // a different picture per call (a trailing byte after IEND keeps it a valid PNG)
          return setTimeout(() => send({ data: [{ b64_json: Buffer.concat([PNG, Buffer.from(String(prompts.length))]).toString('base64') }] }), 150)
        }
        if (req.url === '/v1/chat/completions') {
          const text = String(json.messages.at(-1).content)
          chats.push(text)
          return send({ choices: [{ message: { content: `写好了：${text.replace(/\n+/g, ' / ')}` } }] })
        }
        send({ error: 'not found' }, 404)
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}
const api = async (m, u, b) => (await fetch(BASE + u, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) })).json()

;(async () => {
  const mock = await startMock()
  const M = `http://127.0.0.1:${mock.address().port}`
  await api('POST', '/api/profiles', { name: '批量画图', kind: 'image', adapter: 'openai-compat', endpoint: `${M}/v1`, model: 'gpt-image-1', apiKey: 'sk-img', cost: { amount: 0.2, currency: 'CNY' } })
  await api('POST', '/api/profiles', { name: '写作', kind: 'llm', adapter: 'openai-compat', endpoint: `${M}/v1`, model: 'gpt-4o-mini', apiKey: 'sk-llm' })

  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1840, height: 1040 } })
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()) })
  await page.goto(BASE + '/')
  await page.waitForSelector('[data-testid="save-state"]:has-text("已保存")')

  const node = (t, nth = 0) => page.locator(`[data-testid="node-${t}"]`).nth(nth)
  const handle = (t, id, kind, nth = 0) => page.locator(`.react-flow__node:has([data-testid="node-${t}"]) .react-flow__handle[data-handleid="${id}"].${kind}`).nth(nth)
  async function connect(a, b) {
    const ab = await a.boundingBox(), bb = await b.boundingBox()
    await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2); await page.mouse.down()
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2, { steps: 12 }); await page.mouse.up()
  }
  const runAll = async () => { await page.click('[data-testid="run-all"]'); await page.waitForSelector('[data-testid="confirm-run"]') }
  const waitIdle = () => page.waitForSelector('[data-testid="run-all"]', { timeout: 30000 })

  // 1 a batch of lines → image generation → preview
  await page.dragAndDrop('[data-testid="palette-batch"]', '.react-flow__pane', { targetPosition: { x: 40, y: 60 } })
  await page.dragAndDrop('[data-testid="profile-批量画图"]', '.react-flow__pane', { targetPosition: { x: 460, y: 60 } })
  await page.dragAndDrop('[data-testid="palette-preview"]', '.react-flow__pane', { targetPosition: { x: 900, y: 60 } })
  assert.equal(await node('batch').locator('[data-testid="batch-count"]').innerText(), '还没有条目')
  await node('batch').locator('[data-testid="batch-lines"]').fill('清晨的海边灯塔\n雨夜霓虹街头\n\n雪山下的小木屋')
  assert.equal(await node('batch').locator('[data-testid="batch-count"]').innerText(), '3 条')
  // only the text port is shown while the entries are lines
  assert.equal(await node('batch').locator('.react-flow__handle.source').count(), 1)
  await connect(handle('batch', 'out', 'source'), handle('image-gen', 'prompt', 'target'))
  await connect(handle('image-gen', 'out', 'source'), handle('preview', 'in', 'target'))
  await page.waitForSelector('[data-testid="node-image-gen"] [data-testid="batch-chip"]:has-text("每条运行一次 · 3 次")')
  console.log('1 batch of 3 lines wired into image generation; the node says it runs once per entry')

  // 2 the cost dialog counts every entry
  await runAll()
  assert.match(await page.locator('[data-testid="estimate-summary"]').innerText(), /本次将调用 3 次模型服务/)
  assert.match(await page.locator('[data-testid="estimate-batch"]').innerText(), /批量 3 条 = 3 次/)
  assert.equal(await page.locator('[data-testid="estimate-total"]').innerText(), '¥0.6')
  await page.click('[data-testid="confirm-run"]')
  await waitIdle()
  await page.waitForSelector('[data-testid="node-image-gen"] [data-testid="batch-caption"] >> nth=2')
  const captions = await node('image-gen').locator('[data-testid="batch-caption"]').allInnerTexts()
  assert.deepEqual(captions, ['清晨的海边灯塔', '雨夜霓虹街头', '雪山下的小木屋'])
  assert.deepEqual([...prompts].sort(), ['清晨的海边灯塔', '雨夜霓虹街头', '雪山下的小木屋'].sort())
  assert.equal(await node('image-gen').locator('[data-testid="pick-result"]').count(), 0, 'batched results are not picked one by one')
  assert.equal(await node('preview').locator('[data-testid="batch-caption"]').count(), 3, 'the preview gathers every entry')
  await page.screenshot({ path: path.join(OUT, 'canvas-batch.png') })
  console.log('2 cost dialog said 3 calls / ¥0.6; three results, each captioned with its line; preview gathered them')

  // 3 a new line: only it is generated
  await node('batch').locator('[data-testid="batch-lines"]').fill('清晨的海边灯塔\n雨夜霓虹街头\n雪山下的小木屋\n沙漠里的绿洲')
  await runAll()
  assert.match(await page.locator('[data-testid="estimate-summary"]').innerText(), /本次将调用 1 次模型服务.*3 条复用/)
  await page.click('[data-testid="confirm-run"]')
  await page.waitForSelector('[data-testid="node-image-gen"] [data-testid="batch-caption"] >> nth=3', { timeout: 30000 })
  await waitIdle()
  assert.equal(prompts.length, 4)
  assert.equal(prompts[3], '沙漠里的绿洲')
  console.log('3 a fourth line ran alone; the other three were reused')

  // 4 review mode: tag with the keyboard, filter, tags persist
  await node('image-gen').locator('[data-testid="open-review"]').click()
  await page.waitForSelector('[data-testid="review-cell"]')
  // 4 entries in the newest version (the older version's three are the same files: shown once)
  assert.equal(await page.locator('[data-testid="review-cell"]').count(), 4)
  await page.keyboard.press('1')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('3')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('2')
  await page.keyboard.press('2') // the same key again clears it
  await page.waitForSelector('[data-testid="review-filter-good"]:has-text("1")')
  await page.click('[data-testid="review-filter-good"]')
  assert.equal(await page.locator('[data-testid="review-cell"]').count(), 1)
  assert.match(await page.locator('[data-testid="review-cell"]').innerText(), /清晨的海边灯塔/)
  await page.click('[data-testid="review-filter-none"]')
  assert.equal(await page.locator('[data-testid="review-cell"]').count(), 2)
  await page.click('[data-testid="review-filter-all"]')
  await page.keyboard.press(' ')
  await page.waitForSelector('[data-testid="review-big"]')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="review-grid"]')
  await page.screenshot({ path: path.join(OUT, 'canvas-review.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="review"]', { state: 'detached' })
  // R on the selected node opens it again; the tags are kept on the server
  await node('image-gen').locator('.ntitle').click()
  await page.keyboard.press('r')
  await page.waitForSelector('[data-testid="review-cell"].t-good')
  assert.equal(await page.locator('[data-testid="review-cell"].t-reject').count(), 1)
  await page.keyboard.press('Escape')
  console.log('4 review: tagged 好 / 不要 with 1 / 3, toggled 2 off, filtered, enlarged with space, reopened with R')

  // 5 a file batch: two pictures, the image port appears
  await node('batch').locator('[data-testid="batch-source-files"]').click()
  await node('batch').locator('[data-testid="batch-upload"]').setInputFiles([
    { name: 'a.png', mimeType: 'image/png', buffer: PNG },
    { name: 'b.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.from('b')]) },
  ])
  await page.waitForSelector('[data-testid="node-batch"] [data-testid="batch-count"]:has-text("2 条")')
  // the wired text port stays, the image port is shown for the files
  await page.waitForSelector('.react-flow__node:has([data-testid="node-batch"]) .react-flow__handle[data-handleid="image"].source')
  await node('batch').locator('[data-testid="batch-source-lines"]').click()
  console.log('5 a batch of two uploaded pictures offers its image port')

  // 6 two batches meeting at a text model: crossed, then paired
  await page.dragAndDrop('[data-testid="palette-batch"]', '.react-flow__pane', { targetPosition: { x: 40, y: 560 } })
  await node('batch', 1).locator('[data-testid="batch-lines"]').fill('水彩\n油画')
  await page.dragAndDrop('[data-testid="profile-写作"]', '.react-flow__pane', { targetPosition: { x: 460, y: 620 } })
  await connect(handle('batch', 'out', 'source', 0), handle('llm', 'in', 'target'))
  await connect(handle('batch', 'out', 'source', 1), handle('llm', 'in', 'target'))
  await page.waitForSelector('[data-testid="node-llm"] [data-testid="batch-chip"]:has-text("每条运行一次 · 8 次")')
  await node('llm').locator('.ntitle').click()
  await page.click('[data-testid="inspector"] [data-testid="batch-join-zip"]')
  await page.waitForSelector('[data-testid="node-llm"] [data-testid="batch-chip"]:has-text("每条运行一次 · 2 次")')
  await page.click('[data-testid="node-llm"] [data-testid="run-node"]')
  await page.waitForSelector('[data-testid="node-llm"] [data-testid="batch-values"] .bval >> nth=1', { timeout: 30000 })
  await waitIdle()
  assert.equal(chats.length, 2)
  assert.deepEqual((await node('llm').locator('.blabel').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['1 清晨的海边灯塔 × 水彩', '2 雨夜霓虹街头 × 油画'])
  console.log('6 two batches: 4 × 2 crossed = 8 runs, paired = 2; the text results are grouped by entry')

  assert.deepEqual(errors, [])
  await browser.close()
  mock.close()
  console.log('batch-flow OK')
})().catch((e) => { console.error(e); process.exit(1) })
