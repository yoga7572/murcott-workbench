// Port of ui/packages/zan_shell/src/onboarding.pion, 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7.
// MIT License, Copyright (c) 2026 AFK-surf contributors. See THIRD_PARTY.md.
import { windowBridge } from '@/web/window-bridge'
import type { FirstRunScene } from './first-run-scene'
import { openingWave } from './opening-wave'
import { OPENING_MS } from './opening-tune'

/** Keep the same canvas, springs and pointer across the whole display and all four cards. */
export function stageWindow(): Window | null {
  if (
    !windowBridge()?.firstRun?.stage ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return null
  }
  const stage = window.open('about:blank', 'murcott-first-run')
  if (!stage) {
    return null
  }
  try {
    const doc = stage.document
    doc.title = document.title
    for (const attribute of document.documentElement.attributes) {
      doc.documentElement.setAttribute(attribute.name, attribute.value)
    }
    // The opener has already loaded the complete theme. Avoid a flash of unstyled content.
    const base = doc.createElement('base')
    base.href = document.baseURI
    doc.head.append(base)
    for (const sheet of document.styleSheets) {
      if (sheet.disabled) {
        continue
      }
      const style = doc.createElement('style')
      style.textContent = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n')
      doc.head.append(style)
    }
    for (const element of [doc.documentElement, doc.body]) {
      element.style.setProperty('background', 'transparent', 'important')
      element.style.overflow = 'hidden'
      element.style.margin = '0'
    }
    return stage
  } catch {
    stage.close()
    return null
  }
}

export function playOnStage(
  page: HTMLElement,
  onEnd: () => void,
  scene: FirstRunScene
): (() => void) | null {
  const view = page.ownerDocument.defaultView
  const send = windowBridge()?.firstRun?.stage
  if (!view || view === window || !send) {
    return null
  }
  const signal = new view.AbortController()
  const { parts } = scene
  let ready = false
  let inside = false
  let point: { x: number; y: number } | undefined
  let grip: { id: number; x: number; y: number } | null = null
  let lastFrame = ''
  const listen = { signal: signal.signal }
  const hit = (): void => {
    if (!ready || !point) {
      return
    }
    const box = parts.card.getBoundingClientRect()
    const next =
      !!grip ||
      (point.x >= box.left && point.x < box.right && point.y >= box.top && point.y < box.bottom)
    if (next === inside) {
      return
    }
    inside = next
    void send({ kind: 'pointer', inside }).catch(() => {})
  }
  const report = (frame: number[]): void => {
    const mark = frame.join()
    if (mark === lastFrame) {
      return
    }
    lastFrame = mark
    void send({ kind: 'place', frame }).catch(() => {})
    hit()
  }
  const move = (event: PointerEvent): void => {
    point = { x: event.clientX, y: event.clientY }
    if (grip && grip.id === event.pointerId) {
      scene.move(point.x - grip.x, point.y - grip.y)
    }
    hit()
  }
  const up = (event: PointerEvent): void => {
    if (grip?.id === event.pointerId) {
      grip = null
    }
    move(event)
  }
  parts.card.addEventListener(
    'pointerdown',
    (event) => {
      if (
        !ready ||
        event.button !== 0 ||
        !event.isPrimary ||
        (event.target as Element).closest('button,input,select,textarea,a')
      ) {
        return
      }
      const box = parts.cat.getBoundingClientRect()
      if (
        scene.following &&
        event.clientX >= box.left &&
        event.clientX < box.right &&
        event.clientY >= box.top &&
        event.clientY < box.bottom
      ) {
        return
      }
      const { x, y } = scene.offset
      grip = { id: event.pointerId, x: event.clientX - x, y: event.clientY - y }
      parts.card.setPointerCapture(event.pointerId)
    },
    listen
  )
  page.addEventListener('pointermove', move, listen)
  page.addEventListener('pointerup', up, listen)
  page.addEventListener('pointercancel', up, listen)
  page.addEventListener('lostpointercapture', up, listen)
  page.addEventListener(
    'pointerleave',
    () => {
      if (!grip) {
        point = { x: -1, y: -1 }
        hit()
      }
    },
    listen
  )
  const settled = (): void => {
    if (signal.signal.aborted || ready) {
      return
    }
    ready = true
    onEnd()
    void send({ kind: 'ready' }).catch(() => {})
    hit()
  }
  if (!scene.prepare()) {
    signal.abort()
    view.close()
    return () => {}
  }
  const late = window.setTimeout(settled, OPENING_MS + 3000)
  void send({ kind: 'start', ...openingWave() })
    .then((stage) => {
      if (signal.signal.aborted || ready) {
        return
      }
      if (!stage) {
        return view.close()
      }
      scene.open({ ...stage, report, settled })
    })
    .catch(() => view.close())
  return () => {
    window.clearTimeout(late)
    signal.abort()
  }
}
