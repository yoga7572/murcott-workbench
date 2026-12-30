import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, Folder, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { windowBridge } from '@/web/window-bridge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Cat } from './cat'
import { FirstRunScene } from './first-run-scene'
import { SCENE_PARTS, type SceneParts } from './scene-layout'
import { CliStep, DoneStep, ProjectStep } from './FirstRunSteps'
import { MurcottCat } from './MurcottCat'
import { playOnStage } from './opening-stage'
import { useCliCheck } from './use-cli-check'
import './first-run.css'

const STEPS = ['welcome', 'project', 'cli', 'done'] as const
const STEP_ICONS = { project: Folder, cli: SquareTerminal, done: Check } as const

function findParts(page: HTMLElement): SceneParts {
  const found = SCENE_PARTS.map((name) => [name, page.querySelector(`[data-part="${name}"]`)])
  return Object.fromEntries(found) as SceneParts
}

function keepTabInside(event: React.KeyboardEvent<HTMLElement>): void {
  const page = event.currentTarget
  const stops = [...page.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter(
    (button) => !button.closest('[inert]')
  )
  const edge = event.shiftKey ? stops[0] : stops.at(-1)
  if (page.ownerDocument.activeElement === edge || page.ownerDocument.activeElement === page) {
    event.preventDefault()
    const next = event.shiftKey ? stops.at(-1) : stops[0]
    next?.focus()
  }
}

/** First run, over the whole window: the cat comes up from its foot, then everything draws in to one card. */
export function FirstRun({
  onClose,
  initialStep = 0,
  onStep,
  resumed = false,
  onNeedOwner
}: {
  onClose: () => void
  initialStep?: number
  onStep?: (index: number) => void
  resumed?: boolean
  onNeedOwner?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const pageRef = useRef<HTMLDivElement>(null)
  const sceneRef = useRef<FirstRunScene | null>(null)
  const cardReported = useRef(false)
  const [still] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [settled, setSettled] = useState(false)
  const [index, setIndex] = useState(initialStep)
  // Stays while the card goes back to Welcome, so the step fades out with what it showed.
  const [shownStep, setShownStep] = useState<'project' | 'cli' | 'done'>(() => {
    const step = STEPS[initialStep]
    return step === 'welcome' ? 'project' : step
  })
  const { check, checkAgain } = useCliCheck()
  const repos = useAppStoreKey('repos')
  const projects = useMemo(
    () => repos.map(({ id, displayName }) => ({ id, name: displayName })),
    [repos]
  )
  const hasProject = projects.length > 0
  const step = STEPS[index]
  const go = (to: number): void => {
    onStep?.(to)
    setIndex(to)
    const next = STEPS[to]
    if (next !== 'welcome') {
      setShownStep(next)
    }
  }

  // Before the cat's own effect, which hands itself to the scene.
  useLayoutEffect(() => {
    const page = pageRef.current
    if (!page) {
      return
    }
    const scene = new FirstRunScene(page, findParts(page), {
      still,
      onSettled: () => setSettled(true)
    })
    sceneRef.current = scene
    scene.apply()
    const layout = new ResizeObserver(() => scene.apply())
    layout.observe(page)
    page.focus()
    return () => {
      layout.disconnect()
      scene.dispose()
      sceneRef.current = null
    }
  }, [still])
  const onReady = useCallback((cat: Cat | null) => sceneRef.current?.setCat(cat), [])
  const onShown = useCallback((shown: boolean) => sceneRef.current?.setCatShown(shown), [])
  // After the cat has been handed over: children's effects run first.
  useEffect(() => {
    const scene = sceneRef.current
    const page = pageRef.current
    if (!scene || !page) {
      return
    }
    const cardShown = (): void => {
      if (cardReported.current) {
        return
      }
      cardReported.current = true
      void windowBridge()
        ?.firstRun?.cardShown()
        .catch(() => {})
    }
    const leaveStage =
      still || resumed
        ? null
        : playOnStage(
            page,
            () => {
              scene.settle()
              if (page.ownerDocument === document) {
                cardShown()
              }
            },
            scene
          )
    if (!leaveStage) {
      cardShown()
      if (resumed) {
        scene.settle()
      } else {
        scene.open()
      }
    }
    return () => leaveStage?.()
  }, [still, resumed])
  useEffect(() => {
    sceneRef.current?.showSteps(step !== 'welcome')
    // With no project there is nothing to stand beside the cat, so it has the banner to itself.
    sceneRef.current?.setFree(step === 'project' && !hasProject)
  }, [step, hasProject])
  const pageKey = shownStep
  useLayoutEffect(() => {
    const shown = pageRef.current?.querySelector<HTMLElement>('[data-step-page]')
    if (shown) {
      sceneRef.current?.bringIn(shown)
    }
  }, [pageKey])
  // Return goes on, as on a dialog with one way forward.
  useEffect(() => {
    if (settled) {
      pageRef.current
        ?.querySelector<HTMLElement>(`[data-go="${index === 0 ? 'welcome' : 'steps'}"]`)
        ?.focus({ preventScroll: true })
    }
  }, [settled, index])

  const Beside = STEP_ICONS[shownStep]
  return (
    <div
      ref={pageRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('identity.firstRun.label', 'Welcome to Murcott')}
      tabIndex={-1}
      data-first-run
      className="fixed inset-0 z-40 overflow-hidden text-foreground outline-none select-none"
      onKeyDown={(event) => {
        if (event.key === 'Tab') {
          keepTabInside(event)
        } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div
        data-part="scrim"
        className="absolute inset-0"
        onPointerDown={() => (settled ? onClose() : undefined)}
      />
      <canvas
        data-part="light"
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full"
      />
      <div
        data-part="lift"
        data-look="lift"
        className="pointer-events-none absolute top-0 left-0"
      />
      <section data-part="card" className="absolute top-0 left-0 overflow-hidden">
        <div data-part="ground" data-look="ground" className="absolute inset-0" />
        <div data-part="sky" className="absolute inset-x-0 top-0 overflow-hidden">
          <div data-part="skyShade" data-look="shade" className="absolute inset-0" />
          <div data-part="haze" data-look="haze" className="absolute inset-0" />
        </div>
        <div
          data-part="from"
          data-look="pane"
          className="absolute top-7 flex size-16 items-center justify-center text-muted-foreground"
        >
          <Beside className="size-8" />
        </div>
        <div
          data-part="way"
          aria-hidden="true"
          data-look="way"
          className="absolute top-7 flex h-16 w-14 items-center justify-center"
        >
          <ChevronRight className="size-3.5 opacity-20" />
          <ChevronRight className="size-3.5 opacity-40" />
          <ChevronRight className="size-3.5 opacity-70" />
        </div>
        <div data-part="room" data-look="room" className="absolute top-0 left-0">
          <div data-part="roomEdge" data-look="room-edge" className="absolute inset-0" />
          <div data-part="roomShade" data-look="shade" className="absolute inset-0" />
        </div>
        <div
          data-part="hero"
          inert={index !== 0 || !settled}
          className="absolute inset-x-0 bottom-0 flex h-[304px] flex-col gap-2.5 px-7 pt-7.5 text-center"
        >
          <h2 data-part="title" className="text-2xl font-bold">
            {t('identity.welcome.title', 'Welcome to Murcott')}
          </h2>
          <p data-part="line" className="text-sm text-muted-foreground">
            {t(
              'identity.welcome.body',
              'One place for your coding CLIs. Open a project, start the ones you already use, and see which of them needs you.'
            )}
          </p>
          <div data-part="go" className="absolute inset-x-7 bottom-6">
            <Button type="button" data-go="welcome" className="h-10.5 w-full" onClick={() => go(1)}>
              {t('identity.welcome.start', 'Get started')}
            </Button>
          </div>
        </div>
        <div
          data-part="steps"
          inert={index === 0}
          className="absolute inset-x-0 top-32 bottom-0 flex flex-col px-7 pt-6 pb-6"
        >
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-sm"
            aria-label={t('identity.firstRun.back', 'Back')}
            className="absolute -top-29 left-3"
            onClick={() => go(index - 1)}
          >
            <ArrowLeft className="size-4" />
          </Button>
          <div key={pageKey} data-step-page className="flex min-h-0 flex-1 flex-col">
            {shownStep === 'project' ? (
              <ProjectStep projects={projects} onNeedOwner={onNeedOwner} />
            ) : null}
            {shownStep === 'cli' ? <CliStep check={check} onCheckAgain={checkAgain} /> : null}
            {shownStep === 'done' ? <DoneStep hasProject={hasProject} /> : null}
          </div>
          <Button
            type="button"
            data-go="steps"
            className="h-10.5 w-full shrink-0"
            onClick={() => (shownStep === 'done' ? onClose() : go(index + 1))}
          >
            {shownStep === 'done'
              ? t('identity.firstRun.finish', 'Finish')
              : shownStep === 'project' && !hasProject
                ? t('identity.firstRun.skip', 'Skip')
                : t('identity.firstRun.next', 'Continue')}
          </Button>
        </div>
        <div data-part="hold" className="pointer-events-none absolute top-0 left-0 overflow-hidden">
          <div data-part="cat" className="absolute top-0 left-0 origin-top-left">
            <MurcottCat surface={pageRef} still={still} onReady={onReady} onShown={onShown} />
          </div>
        </div>
        <div data-part="rim" data-look="rim" className="pointer-events-none absolute inset-0" />
      </section>
    </div>
  )
}
