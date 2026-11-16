/** Theme (system / dark / light). Persisted per browser. */
export type ThemePref = 'system' | 'dark' | 'light'

const THEME_KEY = 'hzc.theme'
const INSPECTOR_KEY = 'hzc.inspector'

const read = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* ignore */ } }

let pref: ThemePref = (read(THEME_KEY) as ThemePref) || 'system'
const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: light)') : undefined

function apply() {
  const resolved = pref === 'system' ? (mq?.matches ? 'light' : 'dark') : pref
  document.documentElement.dataset.theme = resolved
  window.dispatchEvent(new CustomEvent('hzc:theme', { detail: resolved }))
}

export function themePref() { return pref }
export function setThemePref(p: ThemePref) { pref = p; write(THEME_KEY, p); apply() }
export function resolvedTheme(): 'dark' | 'light' { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark' }

/** canvas view toggles (bottom toolbar) */
export const viewPref = (k: 'minimap' | 'snap' | 'composer', def: boolean) => { const v = read(`hzc.${k}`); return v === null ? def : v === 'on' }
export const setViewPref = (k: 'minimap' | 'snap' | 'composer', on: boolean) => write(`hzc.${k}`, on ? 'on' : 'off')

/** canvas choices (rc.21): what a left drag on empty canvas does, and the background grid */
export type CanvasTool = 'hand' | 'select'
export type GridStyle = 'lines' | 'dots' | 'none'
export const canvasToolPref = (): CanvasTool => (read('hzc.tool') === 'select' ? 'select' : 'hand')
export const gridStylePref = (): GridStyle => { const v = read('hzc.grid'); return v === 'dots' || v === 'none' ? v : 'lines' }
/** 滚轮操作 (rc.23): the mouse wheel zooms (default), or pans like a trackpad (Ctrl / ⌘ + wheel still zooms) */
export type WheelMode = 'zoom' | 'pan'
export const wheelModePref = (): WheelMode => (read('hzc.wheel') === 'pan' ? 'pan' : 'zoom')
export const setCanvasPref = (k: 'tool' | 'grid' | 'wheel', v: string) => write(`hzc.${k}`, v)

export function inspectorPref() { return read(INSPECTOR_KEY) !== 'off' }
export function setInspectorPref(on: boolean) { write(INSPECTOR_KEY, on ? 'on' : 'off') }

export function initTheme() {
  apply()
  mq?.addEventListener?.('change', () => { if (pref === 'system') apply() })
}
