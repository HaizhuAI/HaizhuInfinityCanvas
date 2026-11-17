// E2E for rc.27: Open Self-Hosted Edition vs Enterprise Commercial Closed Edition,
// Standalone Image & Video Creation Workbenches + One-Click Send-to-Canvas, .hzpack Asset Packs,
// Platform Key Sealing, Credit Pre-Hold + Redeem Codes + HMAC Payment Webhook.
//   node e2e/commercial-and-workbench-flow.cjs
const { chromium } = require('playwright')
const { spawn, execFileSync } = require('node:child_process')
const { createHmac } = require('node:crypto')
const { deflateSync } = require('node:zlib')
const http = require('node:http')
const net = require('node:net')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const ROOT = path.join(__dirname, '..')
const OPEN_SERVER = path.join(ROOT, 'apps', 'server', 'dist', 'index.mjs')
const COM_SERVER = path.join(ROOT, 'apps', 'server-commercial', 'dist', 'index.mjs')
const OUT = process.env.HZC_E2E_OUT || os.tmpdir()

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
  const scanlines = Buffer.alloc(height * (1 + width * 3), 0x46)
  for (let y = 0; y < height; y++) scanlines[y * (1 + width * 3)] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeTinyMp4(tmpDir) {
  const out = path.join(tmpDir, 'demo.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=c=#223344:s=320x180:d=1',
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', out,
  ])
  return fs.readFileSync(out)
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

function startMockProvider(pngBuf, mp4Buf) {
  let M = ''
  let jobSeq = 0
  const srv = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const json = (o, code = 200) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(o))
      }
      if (req.url === '/v1/images/generations' || req.url === '/v1/images/edits') {
        return json({ data: [{ b64_json: pngBuf.toString('base64') }] })
      }
      if (req.method === 'POST' && req.url === '/fal/demo/video') {
        const id = `r${++jobSeq}`
        const u = `${M}/fal/demo/video/requests/${id}`
        return json({ request_id: id, status_url: `${u}/status`, response_url: u, cancel_url: `${u}/cancel` })
      }
      const q = /^\/fal\/demo\/video\/requests\/(r\d+)(\/status|\/cancel)?$/.exec(req.url || '')
      if (q) {
        if (q[2] === '/status') return json({ status: 'COMPLETED' })
        if (q[2] === '/cancel') return json({ ok: true })
        return json({ video: { url: `${M}/files/demo.mp4` } })
      }
      if (req.url === '/files/demo.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4' })
        return res.end(mp4Buf)
      }
      json({ error: 'not found' }, 404)
    })
  })
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      M = `http://127.0.0.1:${srv.address().port}`
      resolve({ url: M, close: () => new Promise((r) => srv.close(r)) })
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
      HZC_TOKEN: '',
      HZC_BLOCK_PRIVATE_NETWORK: '0',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  proc.stdout.on('data', (d) => { log += d })
  proc.stderr.on('data', (d) => { log += d })
  const ready = (async () => {
    for (let i = 0; i < 60; i++) {
      if (proc.exitCode !== null) throw new Error(`server exited (${proc.exitCode}):\n${log}`)
      try {
        const r = await fetch(`${url}/api/health`)
        if (r.ok) return await r.json()
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`server did not become healthy:\n${log}`)
  })()
  const stop = async () => {
    if (proc.exitCode !== null) return
    const done = new Promise((resolve) => proc.once('close', resolve))
    proc.kill()
    await done
  }
  return { proc, url, ready, stop, log: () => log }
}

;(async () => {
  const openDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hzc-e2e-open-'))
  const comDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hzc-e2e-com-'))
  const pngBuf = makeSolidPng(32, 20)
  const mp4Buf = makeTinyMp4(openDir)
  const mock = await startMockProvider(pngBuf, mp4Buf)

  const openPort = await freePort()
  const comPort = await freePort()
  const webhookSecret = 'whsec_rc27_e2e_hmac_secret_987654321'

  const openSrv = startServer(OPEN_SERVER, openDir, openPort, { HZC_ACCOUNTS: '0' })
  const comSrv = startServer(COM_SERVER, comDir, comPort, {
    HZC_ADMIN_EMAILS: 'boss@example.com',
    HZC_SIGNUP: 'open',
    HZC_SIGNUP_BONUS_CREDITS: '20',
    HZC_PAYMENT_WEBHOOK_SECRET: webhookSecret,
  })

  const browser = await chromium.launch()
  const errors = []
  const watch = (page, label) => {
    page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`))
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource.*\b(400|401|402|403)\b/.test(m.text())) {
        errors.push(`${label} console: ${m.text()}`)
      }
    })
  }

  try {
    // =========================================================================
    // PART 1: Open Self-Hosted Edition (@hzc/server)
    // =========================================================================
    const openHealth = await openSrv.ready
    assert.equal(openHealth.edition, 'open', 'open server reports edition=open')

    // Seed BYOK image & video profiles against local mock provider
    for (const body of [
      { name: '自导生图 API', kind: 'image', adapter: 'openai-compat', endpoint: `${mock.url}/v1`, model: 'gpt-image-1', apiKey: 'sk-open-byok-1', defaults: {} },
      { name: '自导视频 API', kind: 'video', adapter: 'fal', endpoint: `${mock.url}/fal`, model: 'demo/video', apiKey: 'fal-open-byok-1', defaults: {} },
    ]) {
      const pr = await fetch(`${openSrv.url}/api/profiles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      assert.equal(pr.status, 201, `failed creating profile: ${await pr.text()}`)
    }

    const openCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
    const openPage = await openCtx.newPage()
    watch(openPage, 'open')
    await openPage.goto(openSrv.url)

    // Default surface in Open Edition must be Infinite Canvas
    await openPage.waitForSelector('[data-testid="surface-canvas"][aria-selected="true"]')
    assert.equal(await openPage.locator('[data-testid="wallet-button"]').count(), 0, 'open edition has no commercial wallet pill')
    console.log('1 [Open] defaults to Infinite Canvas without commercial restrictions')

    // Open Asset Packs rail panel, inspect starter pack, and place @林夕 onto canvas
    await openPage.click('[data-testid="rail-packs"]')
    await openPage.waitForSelector('[data-testid="pack-card-starter-short-drama"]')
    await openPage.click('[data-testid="pack-card-starter-short-drama"] strong')
    await openPage.waitForSelector('[data-testid="pack-sub-char-linxi"]')
    await openPage.click('[data-testid="pack-sub-char-linxi"]')
    await openPage.waitForFunction(() => document.querySelectorAll('.react-flow__node').length >= 1)
    console.log('2 [Open] installed @林夕 from built-in .hzpack starter pack onto canvas')

    // Switch to Image Workbench, generate image with @林夕, then bridge Image -> Video Workbench -> Infinite Canvas
    await openPage.click('[data-testid="surface-image"]')
    await openPage.waitForSelector('[data-testid="workbench-image"]')
    await openPage.fill('[data-testid="wb-prompt"]', '@林夕 站在霓虹雨夜天桥上回眸，电影感冷暖对比光')
    await openPage.click('[data-testid="wb-generate-btn"]')
    await openPage.waitForSelector('[data-testid="wb-item-card"][data-status="done"] img', { timeout: 20000 })
    console.log('3 [Open] generated image in standalone Image Workbench')

    await openPage.click('[data-testid="wb-image-to-video"]')
    await openPage.waitForSelector('[data-testid="workbench-video"]')
    await openPage.waitForSelector('[data-testid="wb-first-frame"] img')
    await openPage.fill('[data-testid="wb-prompt"]', '镜头缓慢推进，霓虹灯雨滴滑落')
    await openPage.click('[data-testid="wb-generate-btn"]')
    await openPage.waitForSelector('[data-testid="wb-item-card"][data-status="done"] video', { timeout: 25000 })
    await openPage.screenshot({ path: path.join(OUT, 'rc27-open-video-workbench.png') })
    console.log('4 [Open] bridged Image -> Video Workbench (first-frame) and generated video')

    // Send generated video to current canvas and verify pre-seeded nodes appear on canvas
    await openPage.click('[data-testid="workbench-video"] [data-testid="wb-item-card"][data-status="done"] [data-testid="wb-to-current-canvas"]')
    await openPage.waitForSelector('[data-testid="surface-canvas"][aria-selected="true"]')
    await openPage.waitForFunction(() => document.querySelectorAll('.react-flow__node-video-gen').length >= 1)
    console.log('5 [Open] one-click Send-to-Canvas placed video-gen + first-frame nodes onto Infinite Canvas')

    // =========================================================================
    // PART 2: Enterprise Commercial Closed Edition (@hzc/server-commercial)
    // =========================================================================
    const comHealth = await comSrv.ready
    assert.equal(comHealth.edition, 'commercial', 'commercial server reports edition=commercial')
    assert.equal(comHealth.accounts, true, 'commercial server enforces accounts=true')
    const unauth = await fetch(`${comSrv.url}/api/projects`)
    assert.equal(unauth.status, 401, 'commercial server rejects unauthenticated access')

    // Admin signs up and configures platform model + redeem code in /admin
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 920 }, colorScheme: 'dark' })
    const adminPage = await adminCtx.newPage()
    watch(adminPage, 'admin')
    await adminPage.goto(`${comSrv.url}/signup`)
    await adminPage.fill('[data-testid="auth-email"]', 'boss@example.com')
    await adminPage.fill('[data-testid="auth-password"]', 'Boss#Canvas2026!')
    await adminPage.click('[data-testid="auth-submit"]')
    await adminPage.waitForSelector('[data-testid="wallet-button"]')

    await adminPage.goto(`${comSrv.url}/admin`)
    await adminPage.waitForSelector('[data-testid="admin-commercial-tabs"]')
    await adminPage.click('[data-testid="adm-tab-models"]')
    await adminPage.click('[data-testid="admin-add-model-btn"]')
    await adminPage.fill('[data-testid="adm-m-name"]', '官方旗舰生图 Pro')
    await adminPage.selectOption('[data-testid="adm-m-kind"]', 'image')
    await adminPage.selectOption('[data-testid="adm-m-adapter"]', 'openai-compat')
    await adminPage.fill('[data-testid="adm-m-model"]', 'gpt-image-1')
    await adminPage.fill('[data-testid="adm-m-endpoint"]', `${mock.url}/v1`)
    await adminPage.fill('[data-testid="adm-m-key"]', 'sk-platform-sealed-top-secret-999')
    await adminPage.fill('[data-testid="adm-m-credits"]', '30')
    await adminPage.click('[data-testid="adm-m-save"]')
    await adminPage.waitForSelector('[data-testid="admin-models-table"] td:has-text("官方旗舰生图 Pro")')

    await adminPage.click('[data-testid="adm-tab-codes"]')
    await adminPage.fill('[data-testid="adm-code-credits"]', '100')
    await adminPage.click('[data-testid="adm-code-generate"]')
    await adminPage.waitForSelector('[data-testid="adm-codes-made"] pre')
    const redeemCode = (await adminPage.innerText('[data-testid="adm-codes-made"] pre')).trim().split(/\s+/)[0]
    assert.match(redeemCode, /^HZC-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/, 'generated HZC redeem code')
    await adminPage.screenshot({ path: path.join(OUT, 'rc27-commercial-admin.png') })
    console.log(`6 [Commercial] Admin configured sealed model (30 credits) & issued redeem code ${redeemCode}`)

    // Regular creator signs up -> lands on Image Workbench -> sees 20 bonus credits
    const userCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' })
    const userPage = await userCtx.newPage()
    watch(userPage, 'creator')
    await userPage.goto(`${comSrv.url}/signup`)
    await userPage.fill('[data-testid="auth-email"]', 'creator@example.com')
    await userPage.fill('[data-testid="auth-password"]', 'Creator#2026!')
    await userPage.click('[data-testid="auth-submit"]')

    // Commercial Edition must land on Image Workbench by default!
    await userPage.waitForSelector('[data-testid="surface-image"][aria-selected="true"]')
    await userPage.waitForSelector('[data-testid="workbench-image"]')
    await userPage.waitForSelector('[data-testid="wallet-button"]:has-text("20 积分")')

    // Verify API key & upstream endpoint are completely sealed from regular user, and BYOK POST /api/profiles is 403
    const secCheck = await userPage.evaluate(async () => {
      const profRes = await fetch('/api/profiles')
      const profText = await profRes.text()
      const addRes = await fetch('/api/profiles', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Hack', kind: 'image', adapter: 'openai-compat', endpoint: 'https://api.openai.com/v1', model: 'x' }),
      })
      return { profText, addStatus: addRes.status }
    })
    assert.ok(!secCheck.profText.includes('sk-platform-sealed'), 'secret key never leaks')
    assert.ok(!secCheck.profText.includes('127.0.0.1'), 'upstream endpoint never leaks')
    assert.equal(secCheck.addStatus, 403, 'regular user cannot add BYOK profiles in commercial edition')
    console.log('7 [Commercial] Creator landed on Image Workbench with 20 credits; upstream keys & endpoints are sealed')

    // Attempt 30-credit generation with only 20 credits -> blocked cleanly, balance stays 20
    await userPage.fill('[data-testid="wb-prompt"]', '古风仙侠云海楼阁，晨曦金光')
    await userPage.click('[data-testid="wb-generate-btn"]')
    await userPage.waitForSelector('.toast:has-text("积分")', { timeout: 10000 })
    assert.match(await userPage.innerText('[data-testid="wallet-button"]'), /20\s*积分/)

    // Redeem the 100-credit code in WalletModal -> balance becomes 120
    await userPage.click('[data-testid="wallet-button"]')
    await userPage.waitForSelector('[data-testid="wallet-modal"]')
    await userPage.fill('[data-testid="redeem-code-input"]', redeemCode)
    await userPage.click('[data-testid="redeem-code-submit"]')
    await userPage.waitForSelector('[data-testid="wallet-balance"]:has-text("120")')
    await userPage.keyboard.press('Escape')
    await userPage.waitForSelector('[data-testid="wallet-modal"]', { state: 'detached' })

    // Generate image (costs 30 credits) -> succeeds, balance becomes 90, send to Infinite Canvas
    await userPage.click('[data-testid="wb-generate-btn"]')
    await userPage.waitForSelector('[data-testid="wb-item-card"][data-status="done"] img', { timeout: 20000 })
    await userPage.waitForSelector('[data-testid="wallet-button"]:has-text("90 积分")')
    await userPage.click('[data-testid="wb-to-current-canvas"]')
    await userPage.waitForSelector('[data-testid="surface-canvas"][aria-selected="true"]')
    await userPage.waitForFunction(() => document.querySelectorAll('.react-flow__node-image-gen').length >= 1)
    console.log('8 [Commercial] Redeemed +100 code -> 120 credits -> generated image (-30 -> 90 credits) -> sent to Infinite Canvas')

    // Verify signed payment webhook (+50 credits) and idempotency
    const whBody = JSON.stringify({
      orderId: 'ord_e2e_rc27_001',
      email: 'creator@example.com',
      credits: 50,
      amountCents: 990,
      currency: 'CNY',
      provider: 'stripe',
    })
    const sig = 'sha256=' + createHmac('sha256', webhookSecret).update(whBody).digest('hex')
    const wh1 = await fetch(`${comSrv.url}/api/webhooks/payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hzc-signature': sig },
      body: whBody,
    })
    assert.equal(wh1.status, 200)
    const wh1Json = await wh1.json()
    assert.equal(wh1Json.balance, 140)
    const wh2 = await fetch(`${comSrv.url}/api/webhooks/payment`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hzc-signature': sig },
      body: whBody,
    })
    const wh2Json = await wh2.json()
    assert.equal(wh2Json.duplicate, true)
    assert.equal(wh2Json.balance, 140)
    console.log('9 [Commercial] Verified HMAC-SHA256 payment webhook (+50 -> 140 credits) & replay idempotency')

    assert.deepEqual(errors, [], `unexpected browser errors:\n${errors.join('\n')}`)
    console.log('ALL rc.27 OPEN + COMMERCIAL + WORKBENCH E2E CHECKS PASSED!')
  } finally {
    await browser.close()
    await openSrv.stop()
    await comSrv.stop()
    await mock.close()
    try { fs.rmSync(openDir, { recursive: true, force: true }) } catch {}
    try { fs.rmSync(comDir, { recursive: true, force: true }) } catch {}
  }
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
