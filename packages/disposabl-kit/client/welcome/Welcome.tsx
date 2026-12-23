import {
  One,
  useUserScheme,
  useReducedMotion,
  useWindowSize,
  useSafeAreaInsets,
  type ScrollHandle,
} from 'one'
import { Button, Menu, SafeArea, Scroll } from 'one/ui'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppLogo } from '../AppLogo'
import { project } from '../../features'
import snowglobe from './snowglobe-3d.jpg'
import drift from './neon-drift.jpg'
import inbox from './inbox-zero.jpg'
import studio from './pulse-studio.jpg'
import scout from './codebase-scout.jpg'

const examples = [
  [snowglobe, 'SnowGlobe 3D', 'Make your own software', 'Crea tu propio software'],
  [drift, 'Neon Drift', 'Build games for every screen', 'Crea juegos para todos'],
  [inbox, 'Inbox Zero', 'Run AI agents on autopilot', 'Automatiza tareas con IA'],
  [studio, 'Pulse Studio', 'Craft apps that feel native', 'Diseña apps nativas'],
  [scout, 'Codebase Scout', 'Ship apps, games & AI agents', 'Lanza apps, juegos y agentes'],
] as const

function Headline({ text }: { text: string; paused?: boolean; reduced?: boolean }) {
  return (
    <h1 className="m-0 min-h-[36px] text-center text-[clamp(20px,6.25vw,36px)] font-medium leading-[1.25] tracking-[-0.8px]">
      {text}
    </h1>
  )
}

export function Welcome({
  onContinue,
  onExplore,
  paused,
  spanish,
  language,
  haptics,
}: {
  onContinue: () => void
  onExplore: () => void
  paused?: boolean
  spanish: boolean
  language: (value: string) => void
  haptics: boolean
}) {
  const { width: screenWidth, height } = useWindowSize()
  const { left, right } = useSafeAreaInsets()
  const width = screenWidth - left - right
  const reduced = useReducedMotion()
  const { value: scheme } = useUserScheme()
  const appState = useSyncExternalStore(One.AppState.subscribe, One.AppState.current)
  const suspended = paused || appState !== 'active'
  const [manual, setManual] = useState(false)
  const [index, setIndex] = useState(0)
  const scroll = useRef<ScrollHandle>(null)
  const selected = useRef(0)
  const direction = useRef(1)
  const swiping = useRef(false)
  const phone = width < 600
  const cardWidth = Math.round(Math.min(width * 0.765, phone ? 360 : 680))
  const cardHeight = Math.max(
    100,
    Math.round(Math.min(height * 0.52, height - 248, cardWidth * (phone ? 1.48 : 0.57))),
  )
  const gap = phone ? 15 : 22
  const stride = cardWidth + gap
  const headline = examples[index]![spanish ? 3 : 2]

  // Keep the selected card centered when the screen rotates or motion is interrupted.
  useLayoutEffect(() => {
    swiping.current = false
    scroll.current?.scrollTo({ x: selected.current * stride, y: 0, animated: false })
  }, [stride, suspended, reduced])

  useEffect(() => {
    if (suspended || reduced || manual) return
    const timer = setTimeout(() => {
      // Reverse at either edge instead of racing past every intervening card.
      if (index === examples.length - 1) direction.current = -1
      if (index === 0) direction.current = 1
      const next = index + direction.current
      scroll.current?.scrollTo({ x: next * stride, y: 0, animated: true })
      selected.current = next
      setIndex(next)
    }, 4400)
    return () => clearTimeout(timer)
  }, [suspended, reduced, manual, index, stride])

  function selectCard(next: number) {
    // Multiple scroll events can arrive before React commits the next headline.
    if (next === selected.current) return
    selected.current = next
    setIndex(next)
    if (haptics) One.Haptics.selection()
  }

  function proceed() {
    if (haptics) One.Haptics.impact('light')
    onContinue()
  }

  return (
    <SafeArea.View
      style={{ paddingTop: 12, paddingBottom: 14 }}
      aria-hidden={paused}
      className={`box-border flex min-h-screen w-full flex-col items-center bg-background font-sans text-foreground ${scheme === 'dark' ? 'scheme-dark [&_.app-logo]:rounded-[20%] [&_.app-logo]:[filter:var(--app-logo-dark-filter,invert(1)_hue-rotate(180deg))]' : 'scheme-light'}`}
    >
      <header className="box-border flex min-h-[44px] w-full flex-row items-center gap-[9px] px-[18px]">
        <Button
          className="flex flex-1 flex-row items-center gap-[9px] border-0 bg-transparent p-0 text-left font-sans text-foreground"
          aria-label={spanish ? 'Inicio' : 'Home'}
          onClick={onExplore}
        >
          <AppLogo size={28} />
          <strong className="min-w-0 flex-1 text-[20px] tracking-[-0.5px] wrap-anywhere">
            {project.name}
          </strong>
        </Button>
        <Menu.Root>
          <Menu.Trigger className="flex min-h-[39px] flex-row items-center gap-1.5 rounded-[24px] border border-border bg-transparent px-[11px] font-sans text-[13px] font-medium text-foreground">
            <svg
              width={15}
              height={15}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.5}
              aria-hidden="true"
            >
              <circle cx={12} cy={12} r={10} />
              <ellipse cx={12} cy={12} rx={4.5} ry={10} />
              <path d="M2 12h20M4 6h16M4 18h16" />
            </svg>
            <span>{spanish ? 'Español' : 'English'}</span>
            <svg
              width={10}
              height={14}
              viewBox="0 0 10 14"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              aria-hidden="true"
            >
              <path d="m1.5 5 3.5-3.5L8.5 5m-7 4 3.5 3.5L8.5 9" />
            </svg>
          </Menu.Trigger>
          <Menu.Popup align="end">
            <Menu.Item onClick={() => language('English')}>English</Menu.Item>
            <Menu.Item onClick={() => language('Español')}>Español</Menu.Item>
          </Menu.Popup>
        </Menu.Root>
      </header>
      <div className="flex w-full flex-1 flex-col justify-center gap-7">
        <Headline key={headline} text={headline} paused={suspended} reduced={reduced} />
        <div style={{ height: cardHeight, width: '100%' }}>
          <Scroll
            ref={scroll}
            axis="x"
            showsHorizontalScrollIndicator={false}
            style={{ width: '100%', height: cardHeight }}
            snapOffsets={examples.map((_, i) => i * stride)}
            deceleration="fast"
            onScroll={({ offset, userInitiated, phase }) => {
              if (suspended) return
              if (userInitiated || phase === 'drag-start') {
                swiping.current = true
                if (!manual) setManual(true)
              }
              // The final snap can be reported as momentum after the finger lifts.
              if (!swiping.current) return
              selectCard(Math.max(0, Math.min(examples.length - 1, Math.round(offset.x / stride))))
              if (phase === 'momentum-end') swiping.current = false
            }}
          >
            <div
              className="flex flex-row items-center"
              style={{ gap, padding: '0 ' + (width - cardWidth) / 2 + 'px' }}
            >
              {examples.map(([image, name], i) => (
                <Button
                  key={name}
                  className="flex shrink-0 flex-row items-center overflow-hidden rounded-[26px] border-0 bg-[#101112] p-0"
                  style={{ width: cardWidth, height: cardHeight }}
                  aria-label={name}
                  onClick={() => {
                    swiping.current = false
                    setManual(true)
                    selectCard(i)
                    scroll.current?.scrollTo({ x: i * stride, y: 0, animated: !reduced })
                  }}
                >
                  <img src={image} alt="" className="h-full w-full object-cover" />
                </Button>
              ))}
            </div>
          </Scroll>
        </div>
      </div>
      <div className="box-border w-full max-w-[460px] px-[21px] text-center">
        <Button
          className="flex min-h-[56px] w-full flex-row items-center justify-center rounded-[calc(var(--radius,12px)+5px)] border-0 bg-primary font-sans text-[20px] font-semibold text-primary-foreground"
          onClick={proceed}
        >
          {spanish ? 'Continuar' : 'Continue'}
        </Button>
      </div>
    </SafeArea.View>
  )
}
