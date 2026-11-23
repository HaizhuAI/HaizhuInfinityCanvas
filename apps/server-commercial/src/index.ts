import { dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  ACCOUNT_TABLES,
  AccountStore,
  APP_VERSION,
  Backups,
  isSignupMode,
  PackStore,
  PluginStore,
  runAdmin,
  SecretBox,
  SkillStore,
  smtpMailer,
  Workspaces,
} from '@hzc/server'
import { buildCommercialApp } from './app'
import { PLATFORM_TABLES, PlatformStore } from './platform'

const here = dirname(fileURLToPath(import.meta.url))
const dataDir = resolve(process.env.HZC_DATA_DIR ?? join(process.cwd(), 'data'))
const port = Number(process.env.PORT ?? 8788)
const host = process.env.HZC_HOST ?? '127.0.0.1'
const allowedHosts = (process.env.HZC_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean)
const loopback = host === '127.0.0.1' || host === 'localhost'

const masterKey = process.env.HZC_MASTER_KEY || undefined
delete process.env.HZC_MASTER_KEY
const secrets = () => new SecretBox(join(dataDir, 'master.key'), masterKey)

// Operator CLI: supports standard user/admin commands PLUS commercial credit & redeem-code commands
if (process.argv[2] === 'admin') {
  const sub = process.argv[3]
  if (sub === 'grant-credits' || sub === 'create-codes') {
    const accounts = new AccountStore(join(dataDir, 'accounts.sqlite'))
    const platform = new PlatformStore(join(dataDir, 'platform.sqlite'), secrets())
    try {
      if (sub === 'grant-credits') {
        const email = process.argv[4]
        const delta = Number(process.argv[5])
        const user = email ? accounts.findByEmail(email) : undefined
        if (!user || !Number.isInteger(delta) || delta === 0) {
          console.log('usage: admin grant-credits <EMAIL> <CREDITS_DELTA>')
          process.exit(2)
        }
        const entry = platform.adjustCredits(user.id, delta, 'admin_adjust', { note: 'CLI admin grant-credits', allowInsufficient: true })
        console.log(`${user.email} 当前积分余额：${entry.balanceAfter}（变动 ${delta > 0 ? `+${delta}` : delta}）`)
        process.exit(0)
      }
      if (sub === 'create-codes') {
        const credits = Number(process.argv[4] ?? 100)
        const count = Number(process.argv[5] ?? 5)
        const res = platform.createRedeemCodes({ credits, count, note: 'CLI batch' })
        console.log(`已生成 ${res.codes.length} 枚面额 ${credits} 积分的兑换码：\n${res.codes.join('\n')}`)
        process.exit(0)
      }
    } finally {
      platform.close()
      accounts.close()
    }
  }
  process.exit(await runAdmin(process.argv.slice(3), dataDir, secrets))
}

if (!loopback && !allowedHosts.length) {
  console.error('[hzc-commercial] Refusing to listen on non-loopback address without HZC_ALLOWED_HOSTS (e.g. studio.example.com)')
  process.exit(1)
}
if (process.env.HZC_BLOCK_PRIVATE_NETWORK === undefined) {
  process.env.HZC_BLOCK_PRIVATE_NETWORK = '1'
}

const backupOpts = {
  keep: process.env.HZC_BACKUP_KEEP ? Number(process.env.HZC_BACKUP_KEEP) : undefined,
  intervalMs: process.env.HZC_BACKUP_HOURS ? Number(process.env.HZC_BACKUP_HOURS) * 3600_000 : undefined,
}
const webDir = process.env.HZC_WEB_DIR ?? resolve(here, '../../web/dist')
const builtinSkills = process.env.HZC_SKILLS_DIR ?? [resolve(here, 'skills'), resolve(here, '../../server/skills')].find((d) => existsSync(d))
const maxParallel = process.env.HZC_MAX_PARALLEL ? Number(process.env.HZC_MAX_PARALLEL) : undefined

const accountBackups = new Backups(dataDir, { ...backupOpts, prefix: 'accounts', tables: ACCOUNT_TABLES })
accountBackups.recoverIfDamaged(join(dataDir, 'accounts.sqlite'))
const accounts = new AccountStore(join(dataDir, 'accounts.sqlite'))
const stopAccountBackups = accountBackups.schedule(accounts)

const platformBackups = new Backups(dataDir, { ...backupOpts, prefix: 'platform', tables: PLATFORM_TABLES })
platformBackups.recoverIfDamaged(join(dataDir, 'platform.sqlite'))
const secretBox = secrets()
const platform = new PlatformStore(join(dataDir, 'platform.sqlite'), secretBox)
const hasBuiltinEnv = !!(
  process.env.HZC_BUILTIN_IMAGE_KEY ||
  process.env.HZC_BUILTIN_VIDEO_KEY ||
  process.env.HZC_BUILTIN_TEXT_KEY ||
  process.env.HZC_SEED_BUILTINS === '1'
)
if (hasBuiltinEnv && process.env.HZC_SEED_BUILTINS !== '0') {
  const seeded = platform.seedBuiltinCatalog()
  if (seeded > 0) {
    console.log(`[hzc-commercial] seeded ${seeded} built-in platform model(s) (0.1x official pricing, Gemini 3.8 Flash default)`)
  }
}
const stopPlatformBackups = platformBackups.schedule(platform)

if (process.env.HZC_SIGNUP_BONUS_CREDITS && platform.getSetting('signup_bonus_credits') === undefined) {
  const n = Number(process.env.HZC_SIGNUP_BONUS_CREDITS)
  if (Number.isInteger(n) && n >= 0) platform.setSignupBonusCredits(n)
}
if (process.env.HZC_ALLOW_AGENT_ACCESS !== undefined && platform.getSetting('allow_agent_access') === undefined) {
  platform.setAgentAccessAllowed(process.env.HZC_ALLOW_AGENT_ACCESS === '1')
}

const platformDir = join(dataDir, 'platform')
const platformSkillsDir = join(platformDir, 'skills')
const platformPacksDir = join(platformDir, 'packs')
const platformPluginsDir = join(platformDir, 'plugins')
const platformPacks = new PackStore(join(platformDir, '_unused_user'), { platformDir: platformPacksDir })
const platformPlugins = new PluginStore(join(platformDir, '_unused_user'), { platformDir: platformPluginsDir })
const platformSkills = new SkillStore(builtinSkills, join(platformDir, '_unused_user'), platformSkillsDir)

const quotaEnv = Number(process.env.HZC_USER_QUOTA_MB)
const defaultQuotaMb = Number.isFinite(quotaEnv) && quotaEnv > 0 ? quotaEnv : 2048

const workspaces = new Workspaces(dataDir, {
  secrets: secretBox,
  builtinSkills,
  platformSkillsDir,
  platformPacksDir,
  platformPluginsDir,
  maxParallel,
  profileCatalog: platform,
  billingForUser: (userId) => platform.billingHooksForUser(userId),
  backupKeep: backupOpts.keep,
  backupIntervalMs: backupOpts.intervalMs,
  quotaBytes: (userId) => (accounts.getUser(userId)?.quotaMb ?? defaultQuotaMb) * 1024 * 1024,
  onStorage: (userId, bytes) => accounts.recordStorage(userId, bytes),
  onRun: (userId) => accounts.recordRun(userId),
})

const prune = setInterval(() => accounts.pruneSessions(), 3600_000)
prune.unref()

const adminEmails = (process.env.HZC_ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
accounts.promoteEmails(adminEmails)
const signupEnv = process.env.HZC_SIGNUP ?? 'invite'
const signup = isSignupMode(signupEnv) ? signupEnv : 'invite'
const mailer = process.env.HZC_SMTP_URL
  ? smtpMailer(process.env.HZC_SMTP_URL, process.env.HZC_MAIL_FROM || 'Haizhu Studio <no-reply@localhost>')
  : undefined

const app = await buildCommercialApp({
  accounts: {
    accounts,
    workspaces,
    signup,
    mailer,
    publicUrl: process.env.HZC_PUBLIC_URL || undefined,
    adminEmails,
    defaultQuotaMb,
    secureCookies: process.env.HZC_SECURE_COOKIES === '1' ? true : 'auto',
  },
  platform,
  platformPacks,
  platformPlugins,
  platformSkills,
  webDir,
  allowedHosts,
  hsts: process.env.HZC_HSTS === '1',
  trustProxy: process.env.HZC_TRUST_PROXY === '1',
  paymentWebhookSecret: process.env.HZC_PAYMENT_WEBHOOK_SECRET || undefined,
})

await app.listen({ port, host })
console.log(
  `[hzc-commercial] Enterprise Commercial Server v${APP_VERSION} listening on http://${host}:${port} (data: ${dataDir}, signup: ${accounts.getSetting('signup') ?? signup})`,
)

let stopping = false
async function shutdown(why: string, code = 0) {
  if (stopping) return
  stopping = true
  console.log(`[hzc-commercial] shutting down (${why})`)
  const closeAll = () => {
    try {
      clearInterval(prune)
      stopAccountBackups()
      stopPlatformBackups()
      workspaces.closeAll()
      platform.close()
      accounts.close()
    } catch { /* ignore */ }
  }
  const force = setTimeout(() => { closeAll(); process.exit(code || 1) }, 10_000)
  force.unref()
  try { await app.close() } catch { /* ignore */ }
  closeAll()
  process.exit(code)
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void shutdown(sig))
process.on('unhandledRejection', (e) => console.error('[hzc-commercial] unhandled promise rejection:', e))
process.on('uncaughtException', (e) => { console.error('[hzc-commercial] uncaught exception:', e); void shutdown('uncaught exception', 1) })
