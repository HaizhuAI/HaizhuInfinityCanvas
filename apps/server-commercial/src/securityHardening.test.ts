import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AccountStore, InFlightGate, PackStore, PluginStore, SecretBox, SkillStore, SlidingRateLimiter, Workspaces } from '@hzc/server'
import { buildCommercialApp } from './app'
import { PlatformStore } from './platform'

const tmpDirs: string[] = []
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true })
})

describe('commercial security hardening: anti-IP-spoofing & anti-OOM guards', () => {
  it('defeats X-Forwarded-For left-hand IP spoofing and prioritizes CF-Connecting-IP behind loopback proxy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hzc-sec-hard-'))
    tmpDirs.push(dir)
    const secrets = new SecretBox(join(dir, 'master.key'))
    const accounts = new AccountStore(join(dir, 'accounts.sqlite'))
    const platform = new PlatformStore(join(dir, 'platform.sqlite'), secrets)
    const workspaces = new Workspaces(dir, { secrets })
    const packs = new PackStore(join(dir, '_u'), { platformDir: join(dir, 'packs') })
    const plugins = new PluginStore(join(dir, '_u'), { platformDir: join(dir, 'plugins') })
    const skills = new SkillStore(undefined, join(dir, '_u'), join(dir, 'skills'))

    await accounts.createUser('victim@example.com', 'CorrectHorseBattery99!')

    const app = await buildCommercialApp({
      accounts: { accounts, workspaces, signup: 'open' },
      platform,
      platformPacks: packs,
      platformPlugins: plugins,
      platformSkills: skills,
      trustProxy: true,
      maxUploadMb: 2,
      maxConcurrentUploads: 2,
    })

    try {
      // Attacker rotates a different fake left-most X-Forwarded-For IP on every attempt;
      // local proxy appends real attacker IP 198.51.100.42 at the right end.
      for (let i = 1; i <= 10; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: '127.0.0.1',
          headers: {
            origin: 'http://localhost',
            'x-forwarded-for': `203.0.113.${i}, 198.51.100.42`,
          },
          payload: { email: `guess${i}@example.com`, password: 'wrong-password-123' },
        })
        expect(res.statusCode).toBe(401)
      }

      // 11th attempt with yet another spoofed XFF prefix is STILL locked out (429)!
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '127.0.0.1',
        headers: {
          origin: 'http://localhost',
          'x-forwarded-for': '8.8.4.4, 198.51.100.42',
        },
        payload: { email: 'victim@example.com', password: 'CorrectHorseBattery99!' },
      })
      expect(blocked.statusCode).toBe(429)

      // Legitimate user arriving via authoritative CF-Connecting-IP is NOT affected, even if XFF mentions attacker IP
      const okLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '127.0.0.1',
        headers: {
          origin: 'http://localhost',
          'cf-connecting-ip': '192.0.2.88',
          'x-forwarded-for': '198.51.100.42',
        },
        payload: { email: 'victim@example.com', password: 'CorrectHorseBattery99!' },
      })
      expect(okLogin.statusCode).toBe(200)
      const userCookie = String(okLogin.headers['set-cookie']).split(';')[0]!

      // Oversized upload (> 2 MB configured cap) is rejected with 413 in preParsing
      const bigBuf = Buffer.alloc(2.5 * 1024 * 1024, 0x42)
      const oversizeRes = await app.inject({
        method: 'POST',
        url: '/api/assets',
        remoteAddress: '127.0.0.1',
        headers: {
          cookie: userCookie,
          origin: 'http://localhost',
          'cf-connecting-ip': '192.0.2.88',
          'content-type': 'video/mp4',
        },
        payload: bigBuf,
      })
      expect(oversizeRes.statusCode).toBe(413)
    } finally {
      await app.close()
      workspaces.closeAll()
      platform.close()
      accounts.close()
    }
  })

  it('enforces SlidingRateLimiter and InFlightGate deterministically', () => {
    const lim = new SlidingRateLimiter(3, 10_000)
    expect(lim.consume('u1', 1000)).toEqual({ ok: true })
    expect(lim.consume('u1', 2000)).toEqual({ ok: true })
    expect(lim.consume('u1', 3000)).toEqual({ ok: true })
    expect(lim.consume('u1', 4000)).toEqual({ ok: false, retryAfterSec: 7 })
    expect(lim.consume('u1', 11_001)).toEqual({ ok: true })

    const gate = new InFlightGate(2)
    const r1 = gate.tryAcquire()
    const r2 = gate.tryAcquire()
    expect(r1).toBeTypeOf('function')
    expect(r2).toBeTypeOf('function')
    expect(gate.tryAcquire()).toBeUndefined()
    r1!()
    const r3 = gate.tryAcquire()
    expect(r3).toBeTypeOf('function')
    r2!()
    r3!()
    expect(gate.active).toBe(0)
  })
})
