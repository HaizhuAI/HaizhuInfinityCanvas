import { useEffect, useRef } from 'react'

/**
 * 悬停预览 (rc.21, after BeefTV): rest the pointer on a video for a moment and its first seconds play,
 * muted, in a loop — without opening it. One video at a time; nothing plays for people who asked for
 * reduced motion; once the person uses the controls (unmutes, pauses) the video is theirs again.
 */
const DELAY_MS = 350
const LOOP_S = 3
let current: { stop: () => void } | null = null

const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } }

export function useHoverPreview() {
  const ref = useRef<HTMLVideoElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const state = useRef({ mine: false, quiet: false })
  const self = useRef<{ stop: () => void }>({ stop: () => undefined })

  self.current.stop = () => {
    clearTimeout(timer.current)
    const v = ref.current, s = state.current
    if (v && s.mine) {
      s.mine = false // before pause(), so the pause isn't taken for the person's
      v.pause()
      try { v.currentTime = 0 } catch { /* not loaded yet */ }
      v.muted = s.quiet
    }
    if (current === self.current) current = null
  }
  useEffect(() => () => self.current.stop(), [])

  const onMouseEnter = () => {
    const v = ref.current
    if (!v || !v.paused || reducedMotion()) return // already playing: the person started it
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (!v.isConnected || !v.paused) return
      if (current && current !== self.current) current.stop()
      current = self.current
      state.current = { mine: true, quiet: v.muted }
      v.muted = true
      try { v.currentTime = 0 } catch { /* not loaded yet */ }
      void v.play().catch(() => { state.current.mine = false })
    }, DELAY_MS)
  }
  const onMouseLeave = () => self.current.stop()
  const videoProps = {
    ref,
    onTimeUpdate: () => { const v = ref.current; if (v && state.current.mine && v.currentTime >= LOOP_S) v.currentTime = 0 },
    // the person took over: leave it playing (or paused) as they chose
    onPause: () => { if (state.current.mine) { state.current.mine = false; clearTimeout(timer.current) } },
    onVolumeChange: () => { const v = ref.current; if (v && state.current.mine && !v.muted) state.current.mine = false },
  }
  return { hoverProps: { onMouseEnter, onMouseLeave }, videoProps }
}
