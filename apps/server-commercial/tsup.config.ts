import { cpSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'tsup'

// Standalone self-contained Enterprise Commercial ESM bundle (`dist/index.mjs` + `dist/skills`).
// Bundles @hzc/core, @hzc/server primitives, and npm dependencies so deployment needs ZERO node_modules
// and ZERO runtime files from apps/server.
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  outExtension: () => ({ js: '.mjs' }),
  noExternal: [/.*/],
  banner: {
    js: "import { createRequire as __hzcCreateRequire } from 'node:module'; const require = __hzcCreateRequire(import.meta.url);",
  },
  onSuccess: async () => {
    cpSync(resolve('../server/src/pack-media'), 'dist/pack-media', { recursive: true })
    const ownSkills = resolve('skills')
    const sharedSkills = resolve('../server/skills')
    if (existsSync(ownSkills)) cpSync(ownSkills, 'dist/skills', { recursive: true })
    else if (existsSync(sharedSkills)) cpSync(sharedSkills, 'dist/skills', { recursive: true })
  },
})
