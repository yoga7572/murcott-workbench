import { useId, useLayoutEffect, useRef } from 'react'
import { openWelcomeScene } from './welcome-scene'

// Each moving group has its own pivot. Nothing redraws between blinks or pointer moves.
export function OrchardCat() {
  const id = useId().replaceAll(':', '')
  const paint = (key: string) => `url(#${id}${key})`
  const scene = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    const svg = scene.current
    if (!svg) {
      return
    }
    const part = (name: string) => svg.querySelector<SVGGElement>(`[data-part="${name}"]`)!
    const face = part('face'),
      gaze = part('gaze'),
      eyes = part('eyes'),
      paw = part('paw')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let blink: ReturnType<typeof setTimeout>,
      frame = 0,
      x = 0,
      y = 0
    const cleanup = () => {
      clearTimeout(blink)
      cancelAnimationFrame(frame)
      frame = 0
      for (const animation of svg.getAnimations({ subtree: true })) {
        animation.cancel()
      }
      for (const node of [face, gaze]) {
        node.style.transform = ''
      }
    }
    const wink = () => {
      if (motion.matches || document.hidden) {
        return
      }
      eyes.animate(
        [
          { transform: 'scaleY(1)' },
          { transform: 'scaleY(.055)', offset: 0.48 },
          { transform: 'scaleY(1)' }
        ],
        { duration: 165 }
      )
      blink = setTimeout(wink, 3500 + Math.random() * 2300)
    }
    const wave = () => {
      if (motion.matches || paw.getAnimations().length) {
        return
      }
      paw.animate(
        [
          'translateY(0)',
          'translate(4px,-19px) rotate(18deg)',
          'translate(-2px,-15px) rotate(-8deg)',
          'translateY(0)'
        ].map((transform) => ({ transform })),
        { duration: 710, easing: 'ease-in-out' }
      )
    }
    const move = (event: PointerEvent) => {
      if (motion.matches || document.hidden) {
        return
      }
      x = event.clientX
      y = event.clientY
      if (frame) {
        return
      }
      frame = requestAnimationFrame(() => {
        frame = 0
        const r = svg.getBoundingClientRect()
        const dx = (x - r.left - r.width / 2) / Math.max(1, r.width)
        const dy = (y - r.top - r.height * 0.57) / Math.max(1, r.height)
        const scale = Math.max(0.62, Math.hypot(dx, dy))
        gaze.style.transform = `translate(${(dx / scale) * 3.2}px,${(dy / scale) * 3.3}px)`
        face.style.transform = `rotate(${(dx / scale) * 4}deg) translateY(${(dy / scale) * 3}px)`
      })
    }
    const resume = () => {
      cleanup()
      if (!document.hidden && !motion.matches) {
        blink = setTimeout(wink, 2750)
      }
    }
    resume()
    const dismiss = openWelcomeScene(svg, motion, wave)
    window.addEventListener('pointermove', move)
    svg.addEventListener('pointerenter', wave)
    document.addEventListener('visibilitychange', resume)
    motion.addEventListener('change', resume)
    return () => {
      dismiss()
      cleanup()
      window.removeEventListener('pointermove', move)
      svg.removeEventListener('pointerenter', wave)
      document.removeEventListener('visibilitychange', resume)
      motion.removeEventListener('change', resume)
    }
  }, [])

  return (
    <svg
      ref={scene}
      viewBox="0 0 300 180"
      aria-hidden="true"
      data-orchard-cat=""
      className="relative z-10 -mb-6 w-64 max-w-full @max-xs:w-48"
      style={{ transformOrigin: '50% 82%' }}
    >
      <defs>
        <radialGradient id={`${id}fur`} cx=".42" cy=".23" r=".79">
          <stop stopColor="#fff" />
          <stop offset=".56" stopColor="#f9f8fc" />
          <stop offset=".9" stopColor="#dddde8" />
          <stop offset="1" stopColor="#aaaab8" />
        </radialGradient>
        <radialGradient id={`${id}cream`} cx=".49" cy=".22" r=".82">
          <stop stopColor="#fffef8" />
          <stop offset=".72" stopColor="#f7f7fa" />
          <stop offset="1" stopColor="#cecdd8" />
        </radialGradient>
        <radialGradient id={`${id}iris`} cx=".43" cy=".21" r=".8">
          <stop stopColor="#62453a" />
          <stop offset=".65" stopColor="#261e21" />
          <stop offset="1" stopColor="#50332a" />
        </radialGradient>
        <linearGradient id={`${id}ear`} x2=".38" y2="1">
          <stop stopColor="#f89862" />
          <stop offset="1" stopColor="#9e3f29" />
        </linearGradient>
        <linearGradient id={`${id}green`} x2="1" y2=".75">
          <stop stopColor="#ffdd82" />
          <stop offset=".58" stopColor="#ff992e" />
          <stop offset="1" stopColor="#ed601b" />
        </linearGradient>
        <radialGradient id={`${id}halo`}>
          <stop stopColor="#ffb65c" stopOpacity=".23" />
          <stop offset="1" stopColor="#ffb65c" stopOpacity="0" />
        </radialGradient>
        <clipPath id={`${id}lip`}>
          <rect width="300" height="148" />
        </clipPath>
        <path id={`${id}earShape`} d="M79 88C69 67 71 23 82 21C93 18 125 44 132 58Z" />
        <g id={`${id}earPair`}>
          <use href={`#${id}earShape`} fill={paint('fur')} stroke="#d2d0db" strokeWidth="1.7" />
          <path d="M83 71Q75 29 85 31Q97 34 117 57Z" fill={paint('ear')} />
          <path d="M85 64L85 50L92 58L95 51L105 62Z" fill="#ffe4bf" />
        </g>
        <g id={`${id}foot`}>
          <ellipse cx="0" cy="7" rx="23" ry="11" fill="#662c1a" opacity=".095" />
          <path
            d="M-21 1 C-21-24 19-26 21-1 C23 10 12 14 0 14 C-14 14-22 10-21 1Z"
            fill={paint('cream')}
          />
          <path
            d="M-8 4Q-11 9-7 13M6 4Q4 9 7 13"
            stroke="#d99b68"
            opacity=".55"
            strokeWidth="1.5"
            fill="none"
            strokeLinecap="round"
          />
        </g>
      </defs>
      <ellipse cx="150" cy="99" rx="147" ry="96" fill={paint('halo')} />
      <g clipPath={paint('lip')}>
        <g data-part="body" style={{ transformOrigin: '150px 144px' }}>
          <g
            data-part="face"
            style={{ transformOrigin: '150px 125px' }}
            className="motion-safe:transition-transform motion-safe:duration-300"
          >
            <use href={`#${id}earPair`} />
            <use href={`#${id}earPair`} transform="translate(300 0) scale(-1 1)" />
            <path
              d="M70 102C70 64 101 39 150 39S230 64 230 102C238 139 201 165 150 165S62 139 70 102"
              fill={paint('fur')}
            />
            <path
              d="M118 46Q127 72 135 69L134 41M145 40Q149 84 156 61L158 40M169 41Q163 80 181 53L185 46"
              fill="#afadbd"
              opacity=".38"
            />
            <path
              d="M76 91Q110 105 70 103M70 113Q100 115 74 123M224 91Q190 105 230 103M230 113Q200 115 226 123"
              fill="#a6a3b9"
              opacity=".52"
            />
            <path
              d="M87 138C92 117 117 117 128 103C139 89 139 79 150 79S161 89 172 103C183 117 208 117 213 138Q208 160 150 165Q92 160 87 138"
              fill={paint('cream')}
            />
            <g data-part="eyes" style={{ transformOrigin: '150px 94px' }}>
              {[115, 185].map((cx) => (
                <g key={cx}>
                  <ellipse cx={cx} cy="95" rx="20" ry="22" fill="#fff9ea" />
                  <ellipse cx={cx} cy="97" rx="19" ry="21" fill="#fdf4db" />
                </g>
              ))}
              <g
                data-part="gaze"
                className="motion-safe:transition-transform motion-safe:duration-100"
              >
                {[117, 183].map((cx) => (
                  <g key={cx}>
                    <ellipse cx={cx} cy="95" rx="15" ry="17.5" fill={paint('iris')} />
                    <circle cx={cx - 4} cy="88" r="4.6" fill="#fff" />
                    <circle cx={cx + 6} cy="99" r="2.1" fill="#ffd099" />
                  </g>
                ))}
              </g>
            </g>
            <g fill="none" stroke="#734331" strokeWidth="2.3" strokeLinecap="round">
              <path d="M150 117V120C148 127 141 127 138 123M150 120C152 127 159 127 162 123" />
              <path d="M103 67Q108 62 114 64M186 64Q192 62 197 67" />
              <path
                d="M98 119L57 114M100 124L62 131M202 119L243 114M200 124L238 131"
                opacity=".56"
                strokeWidth="1.45"
              />
            </g>
            <path d="M143 113Q142 109 150 109T157 113Q150 124 143 113" fill="#983d2d" />
            <g data-part="leaf" style={{ transformOrigin: '147px 42px' }}>
              <path d="M143 42Q147 8 183 13Q179 43 143 42" fill={paint('green')} />
              <path d="M144 41Q153 29 173 19" fill="none" stroke="#dd632b" strokeWidth="2" />
            </g>
          </g>
        </g>
      </g>
      <use href={`#${id}foot`} transform="translate(103 147)" />
      <g data-part="paw" style={{ transformOrigin: '194px 148px' }}>
        <use href={`#${id}foot`} transform="translate(197 147)" />
      </g>
    </svg>
  )
}
