import { useEffect, useRef, type RefObject } from 'react'
import type { Cat } from './cat'
import { mountCat } from './cat-engine'

/** The cat, as wide as the element it is in. It only draws: what it hears is `surface`. */
export function MurcottCat({
  surface,
  still,
  onReady,
  onShown
}: {
  surface: RefObject<HTMLElement | null>
  still: boolean
  onReady: (cat: Cat | null) => void
  onShown: (shown: boolean) => void
}): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host || !surface.current) {
      return
    }
    // A canvas of its own each time: one whose GPU context was let go cannot be drawn on again.
    const canvas = host.ownerDocument.createElement('canvas')
    canvas.className = 'block h-auto w-full'
    host.append(canvas)
    const cat = mountCat(canvas, { surface: surface.current, still, opening: true, onShown })
    onReady(cat)
    return () => {
      onReady(null)
      cat.dispose()
      canvas.remove()
    }
  }, [surface, still, onReady, onShown])
  return <div ref={hostRef} aria-hidden="true" />
}
