import { defineConfig } from 'vitest/config'

// scrypt (accounts) and fresh workspaces are slower on Windows and busy CI machines than the 5 s default
export default defineConfig({ test: { setupFiles: ['./src/test-setup.ts'], testTimeout: 20_000, hookTimeout: 60_000 } })
