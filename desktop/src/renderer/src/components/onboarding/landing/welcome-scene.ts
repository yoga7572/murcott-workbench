// Motion reference: AFK-surf/zan #1027, onboarding_tune.pion. Keep the
// rise, wave and fold inside the empty workspace. No screen or Dock capture.
let introduced = false

export function openWelcomeScene(svg: SVGSVGElement, motion: MediaQueryList, wave: () => void) {
  const stage = svg.closest<HTMLElement>('[data-orchard-welcome]')
  const card = stage?.querySelector<HTMLElement>('[data-orchard-card]')
  if (!stage || !card || motion.matches || document.hidden || introduced) return () => {}
  const bounds = stage.getBoundingClientRect()
  const cat = svg.getBoundingClientRect()
  if (cat.width === 0 || bounds.height < 440 || stage.scrollHeight > stage.clientHeight) {
    return () => {}
  }

  // The origin is between the two paws. Anchor it to the bottom of the
  // workspace even with unequal sidebars or a vertically resized window.
  const scale = Math.min(
    3.25,
    (bounds.width * 0.94) / cat.width,
    (bounds.height * 0.78) / cat.height
  )
  const floor = bounds.bottom - cat.top - 0.82 * cat.height - 0.18 * cat.height * scale
  const rise = 1200
  const fold = 650
  const hold = 1180
  const start = 160
  const foldAt = start + rise + hold
  const animations: Animation[] = []
  const events = new AbortController()
  const signal = events.signal
  const play = (
    el: Element,
    frames: Keyframe[],
    duration: number,
    delay = 0,
    easing = 'ease-in-out'
  ) => {
    animations.push(el.animate(frames, { duration, delay, fill: 'backwards', easing }))
  }
  const rest = `translateY(${floor}px) scale(${scale})`
  const ease = 'cubic-bezier(.19,.8,.22,1)'
  // Apply easing to each movement, never to the whole clock. The paws
  // must stay on the edge until the card begins its separate animation.
  play(
    svg,
    [
      { transform: `translateY(${floor + cat.height * scale}px) scale(${scale})`, easing: ease },
      { transform: rest, offset: rise / (rise + hold + fold) },
      { transform: rest, offset: (rise + hold) / (rise + hold + fold), easing: ease },
      { transform: 'translateY(-4px) scale(.985)', offset: 0.96 },
      { transform: 'none' }
    ],
    rise + hold + fold,
    start,
    'linear'
  )
  play(
    card,
    [
      { opacity: 0, transform: 'translateY(72px) scale(.52,.22)', borderRadius: '42px' },
      { opacity: 1, transform: 'translateY(-3px) scale(1.015)', offset: 0.8 },
      { opacity: 1, transform: 'none' }
    ],
    fold,
    foldAt
  )
  for (const child of card.children) {
    play(
      child,
      [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'none' }
      ],
      260,
      foldAt + fold * 0.6
    )
  }
  const glow = stage.querySelector('[data-orchard-glow]')
  if (glow) {
    play(
      glow,
      [
        { opacity: 0, transform: 'translateY(45%) scale(.7)' },
        { opacity: 1, transform: 'translateY(0) scale(1.18)', offset: 0.33 },
        { opacity: 0.84, transform: 'translateY(-8%) scale(1)', offset: 0.72 },
        { opacity: 0, transform: 'translateY(-22%) scale(.46)' }
      ],
      foldAt + fold
    )
  }
  const waveTimer = window.setTimeout(wave, start + rise - 70)
  const mark = window.requestAnimationFrame(() => {
    introduced = true
  })
  function finish() {
    events.abort()
    window.cancelAnimationFrame(mark)
    window.clearTimeout(waveTimer)
    for (const animation of animations) animation.cancel()
  }
  for (const action of ['pointerdown', 'keydown', 'focusin', 'wheel', 'resize']) {
    window.addEventListener(action, finish, { signal, capture: true, passive: true })
  }
  document.addEventListener('visibilitychange', finish, { signal })
  motion.addEventListener('change', finish, { signal })
  void Promise.all(animations.map((item) => item.finished)).then(finish, () => {})
  return finish
}
