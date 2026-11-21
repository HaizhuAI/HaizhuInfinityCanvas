// E2E for rc.28: Third-Party Plugin Ecosystem, Raw ComfyUI API Workflow Import & Live Canvas Run,
// Multi-Skill Tolerant ZIP Batch Import, Agent Plugin v1.0.0 .zip Export, and Commercial Admin Plugins Tab.
//   node e2e/plugins-and-skills-flow.cjs
const { chromium } = require('playwright')
const { spawn } = require('node:child_process')
const { crc32, deflateSync } = require('node:zlib')
const http = require('node:http')
const net = require('node:net')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const ROOT = path.join(__dirname, '..')
const OPEN_SERVER = path.join(ROOT, 'apps', 'server', 'dist', 'index.mjs')
const COM_SERVER = path.join(ROOT, 'apps', 'server-commercial', 'dist', 'index.mjs')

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
  const scanlines = Buffer.alloc(height * (1 + width * 3), 0x58)
  for (let y = 0; y < height; y++) scanlines[y * (1 + width * 3)] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeSimpleZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8')
    const sum = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x0800, 6)
    lh.writeUInt16LE(0, 8)
    lh.writeUInt32LE(sum, 14)
    lh.writeUInt32LE(data.length, 18)
    lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(name.length, 26)
    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt32LE(sum, 16)
    cd.writeUInt32LE(data.length, 20)
    cd.writeUInt32LE(data.length, 24)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt32LE(offset, 42)
    locals.push(lh, name, data)
    centrals.push(cd, name)
    offset += 30 + name.length + data.length
  }
  const dirBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(dirBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, dirBuf, eocd])
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
}

function startMockComfy(pngBuf) {
  let jobSeq = 0
  const srv = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const json = (o, code = 200) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(o))
      }
      if (req.url === '/system_stats') {
        return json({ system: { comfyui_version: '0.3.28' }, devices: [{ name: 'Mock RTX 4090' }] })
      }
      if (req.url && req.url.startsWith('/object_info/')) {
        return json({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sd_xl_turbo_1.0_fp16.safetensors']] } } } })
      }
      if (req.method === 'POST' && req.url === '/prompt') {
        const id = `comfy_${++jobSeq}`
        return json({ prompt_id: id })
      }
      if (req.url === '/queue') {
        return json({ queue_running: [], queue_pending: [] })
      }
      const hist = /^\/history\/(comfy_\d+)$/.exec(req.url || '')
      if (hist) {
        return json({
          [hist[1]]: {
            status: { status_str: 'success', completed: true },
            outputs: { '7': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } },
          },
        })
      }
      if (req.url && req.url.startsWith('/view?')) {
        res.writeHead(200, { 'content-type': 'image/png' })
        return res.end(pngBuf)
      }
      json({ error: 'not found' }, 404)
    })
  })
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) })
    })
  })
}

function startServer(entry, dataDir, port, extraEnv = {}) {
  const url = `http://127.0.0.1:${port}`
  const proc = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: {
      ...process.env,
      HZC_DATA_DIR: dataDir,
      HZC_WEB_DIR: path.join(ROOT, 'apps', 'web', 'dist'),
      PORT: String(port),
      HZC_HOST: '127.0.0.1',
      HZC_BLOCK_PRIVATE_NETWORK: '0',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  proc.stdout.on('data', (d) => { logs += d.toString() })
  proc.stderr.on('data', (d) => { logs += d.toString() })
  return {
    url,
    proc,
    logs: () => logs,
    async waitReady() {
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`${url}/api/health`)
          if (r.ok) return await r.json()
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 150))
      }
      throw new Error(`Server failed to start on ${url}:\n${logs}`)
    },
    async stop() {
      if (proc.exitCode === null) {
        proc.kill()
        await new Promise((r) => setTimeout(r, 300))
      }
    },
  }
}

;(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hzc-e2e-rc28-'))
  const pngBuf = makeSolidPng(96, 64)
  const comfy = await startMockComfy(pngBuf)
  const openPort = await freePort()
  const comPort = await freePort()

  const openSrv = startServer(OPEN_SERVER, path.join(tmp, 'open-data'), openPort)
  const comSrv = startServer(COM_SERVER, path.join(tmp, 'com-data'), comPort, {
    HZC_ADMIN_EMAILS: 'admin@studio.example',
    HZC_SIGNUP: 'open',
  })

  let browser
  try {
    const openHealth = await openSrv.waitReady()
    const comHealth = await comSrv.waitReady()
    assert.equal(openHealth.version, require('../package.json').version)
    assert.equal(comHealth.version, require('../package.json').version)

    // Prepare a raw ComfyUI workflow JSON and a multi-skill ZIP archive
    const comfyWfFile = path.join(tmp, 'my-anime-comfy-api.json')
    fs.writeFileSync(comfyWfFile, JSON.stringify({
      '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sd_xl_turbo_1.0_fp16.safetensors' } },
      '2': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}', clip: ['1', 1] }, _meta: { title: 'Positive Prompt' } },
      '3': { class_type: 'CLIPTextEncode', inputs: { text: '{{negative_prompt}}', clip: ['1', 1] }, _meta: { title: 'Negative Prompt' } },
      '4': { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
      '5': { class_type: 'KSampler', inputs: { seed: 42, steps: 8, cfg: 6, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] } },
      '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'E2E', images: ['5', 0] } },
    }, null, 2))

    const multiSkillZipFile = path.join(tmp, 'community-skills.zip')
    fs.writeFileSync(multiSkillZipFile, makeSimpleZip([
      {
        name: 'pack-main/skills/Manga_Storyboard/SKILL.md',
        data: '---\nname: Manga_Storyboard\ndescription: Use when: user wants comic storyboard: fast\n---\n\n# 漫剧快拆\n\n参考 STANDARDS.md。',
      },
      {
        name: 'pack-main/skills/Manga_Storyboard/STANDARDS.md',
        data: '竖屏构图黄金法则',
      },
      {
        name: 'pack-main/skills/aid-style/aid-skill.json',
        data: JSON.stringify({
          id: 'aid-cyber-prompt',
          name: 'AID 赛博提示词专家',
          description: '强化霓虹光影提示词',
          systemPrompt: '# 赛博提示词\n\n强调体积雾与边缘光。',
        }),
      },
    ]))

    browser = await chromium.launch({ headless: true })
    const errors = []

    // =========================================================================
    // PART 1: Open Edition — Plugins Tab, Raw ComfyUI Workflow Import & Live Run,
    //         Multi-Skill Tolerant ZIP Batch Import, and Agent Plugin .zip Export
    // =========================================================================
    const openCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
    const page = await openCtx.newPage()
    page.on('pageerror', (e) => errors.push(`open pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`open console: ${m.text()}`) })

    await page.goto(openSrv.url, { waitUntil: 'networkidle' })
    await page.locator('button[aria-label="设置"]').click()

    // 1.1 Switch to Plugins Ecosystem tab
    await page.getByTestId('settings-tab-plugins').click()
    await page.getByTestId('plugins-pane').waitFor()
    await page.getByTestId('plugin-card-vidu-video').waitFor()
    await page.getByTestId('plugin-card-gemini-native-image').waitFor()
    await page.getByTestId('plugin-card-comfyui-sdxl-flux-image').waitFor()

    // Upload raw ComfyUI Save (API Format) JSON and click "以此创建模型"
    await page.getByTestId('plugin-file-input').setInputFiles(comfyWfFile)
    const importedCard = page.getByTestId('plugin-card-comfy-my-anime-comfy-api')
    await importedCard.waitFor()
    await page.getByTestId('plugin-use-comfy-my-anime-comfy-api').click()

    // Now on Profiles tab: edit the newly created ComfyUI profile to point at our mock ComfyUI port & test connection!
    const pcard = page.getByTestId('pcard-my-anime-comfy-api')
    await pcard.waitFor()
    await pcard.locator('button[title="编辑"]').click()
    await page.getByTestId('pf-endpoint').fill(comfy.url)
    await page.getByTestId('pf-test').click()
    const testRes = page.getByTestId('pf-test-result')
    await testRes.waitFor()
    assert.match(await testRes.textContent(), /ComfyUI/)
    await page.getByTestId('pf-save').click()

    // 1.2 Switch to Skills tab: verify 8 built-in skills and batch-import community-skills.zip
    await page.getByTestId('settings-tab-skills').click()
    await page.getByTestId('skill-ecommerce-marketing-director').waitFor()
    await page.getByTestId('skill-motion-comic-storyboard').waitFor()
    await page.getByTestId('skill-annotation-visual-reverse').waitFor()
    await page.getByTestId('skill-cinematic-continuity-prompt').waitFor()

    await page.getByTestId('skill-zip-input').setInputFiles(multiSkillZipFile)
    await page.getByTestId('skill-manga-storyboard').waitFor()
    await page.getByTestId('skill-aid-cyber-prompt').waitFor()

    // 1.3 Switch to Agent Access tab and download Agent Plugin .zip
    await page.getByTestId('settings-tab-agent').click()
    await page.getByTestId('agent-switch').click()
    await page.getByTestId('agent-plugin-zip').waitFor()
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('agent-plugin-zip').click(),
    ])
    assert.equal(dl.suggestedFilename(), 'haizhu-canvas-agent-plugin.zip')
    const dlPath = await dl.path()
    assert.ok(fs.statSync(dlPath).size > 500)

    // Close Settings and run a live generation in Image Workbench using the imported ComfyUI workflow model!
    await page.keyboard.press('Escape')
    await page.getByTestId('surface-image').click()
    await page.waitForSelector('[data-testid="workbench-image"]')
    await page.getByTestId('wb-prompt').fill('用 ComfyUI 本机工作流生成蒸汽波日落灯塔')
    await page.getByTestId('wb-generate-btn').click()
    await page.waitForSelector('[data-testid="wb-item-card"][data-status="done"] img', { timeout: 20_000 })

    // =========================================================================
    // PART 2: Commercial Edition — Admin Console Plugins Tab -> One-Click Priced Model
    // =========================================================================
    const comCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const cpage = await comCtx.newPage()
    cpage.on('pageerror', (e) => errors.push(`com pageerror: ${e.message}`))
    cpage.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*\b(400|401|402|403)\b/.test(m.text())) errors.push(`com console: ${m.text()}`) })

    await cpage.goto(`${comSrv.url}/signup`, { waitUntil: 'networkidle' })
    await cpage.fill('[data-testid="auth-email"]', 'admin@studio.example')
    await cpage.fill('[data-testid="auth-password"]', 'AdminPass#2026')
    await cpage.click('[data-testid="auth-submit"]')
    await cpage.waitForSelector('[data-testid="wallet-button"]')

    await cpage.goto(`${comSrv.url}/admin`, { waitUntil: 'networkidle' })
    await cpage.getByTestId('adm-tab-plugins').click()
    await cpage.getByTestId('adm-plugins-sec').waitFor()
    await cpage.getByTestId('adm-plugin-create-model-vidu-video').click()
    await cpage.getByTestId('admin-models-table').waitFor()
    assert.match(await cpage.getByTestId('admin-models-table').textContent(), /生数 Vidu 视频协议插件/)

    assert.deepEqual(errors, [], `Unexpected browser errors:\n${errors.join('\n')}`)
    console.log('PASS: e2e/plugins-and-skills-flow.cjs (ComfyUI workflow import + run, multi-skill tolerant batch zip, Agent Plugin .zip, Commercial Admin plugins)')
  } finally {
    if (browser) await browser.close()
    await openSrv.stop()
    await comSrv.stop()
    await comfy.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
