import { ArrowRight, Check, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { RepoInfo, RepoTarget, Scope } from '../../../shared/types.ts'
import { liveVersion, refName, sha, version, type Tone } from '../format.ts'
import { cx, Dot, Mono } from './ui.tsx'

export type PartState = 'idle' | 'waiting' | 'active' | 'done' | 'failed' | 'skipped'
export interface Part {
  key: Exclude<Scope, 'both'> | 'lb'
  title: string
  folder: string
  now?: RepoInfo | null
  next?: RepoTarget
  service?: { name: string; tone: Tone; text: string }
  state?: PartState
  /** The update did not go through, so the current version is still the live one. */
  kept?: boolean
  /** A short remark next to the title. */
  remark?: { tone: Tone; text: string }
  detail?: ReactNode
  actions?: ReactNode
}

const TEXT: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', run: 'text-run', muted: 'text-soft' }

/** The site as it exists on the server: nginx in front, and the parts it sends traffic to. */
export function Schematic({ proxy, parts }: { proxy: { state?: PartState; tone: Tone; text: string; actions?: ReactNode }; parts: Part[] }) {
  return (
    <div className="grid lg:grid-cols-[132px_56px_minmax(0,1fr)]">
      <div className="flex items-center max-lg:mb-3">
        <div className={cx('w-full rounded-2xl p-4 ring-1 transition-shadow duration-300 ring-inset max-lg:flex max-lg:items-center max-lg:gap-3', RING[proxy.state ?? 'idle'])}>
          <p className="font-medium">nginx</p>
          <p className={cx('flex items-center gap-2 text-xs lg:mt-1', TEXT[proxy.tone])}><Dot tone={proxy.tone} live={proxy.state === 'active'} />{proxy.text}</p>
          {proxy.actions && <div className="-mb-1 -ml-2 flex max-lg:ml-auto lg:mt-2">{proxy.actions}</div>}
        </div>
      </div>
      <Wires states={parts.map((p) => p.state ?? 'idle')} />
      <ul className="grid min-w-0 auto-rows-fr">
        {parts.map((p) => <li key={p.key} className="min-w-0 py-1.5"><PartCard p={p} /></li>)}
      </ul>
    </div>
  )
}

const RING: Record<PartState, string> = {
  idle: 'bg-raised/50 ring-line', waiting: 'bg-raised/30 ring-line', skipped: 'bg-raised/30 ring-line',
  active: 'bg-raised ring-run/60', done: 'bg-raised/50 ring-ok/35', failed: 'bg-bad/5 ring-bad/50',
}

function PartCard({ p }: { p: Part }) {
  const state = p.state ?? 'idle'
  const already = !!p.next && !!p.now && (p.next.tag ? p.now.tags.includes(p.next.tag) : false)
  return (
    <div className={cx('relative flex h-full flex-col justify-center overflow-hidden rounded-2xl px-5 py-4 ring-1 transition-[background-color,box-shadow,opacity] duration-300 ring-inset', RING[state], state === 'skipped' && 'opacity-60')}>
      <div className="flex min-h-6 items-center gap-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        <h3 className="font-medium whitespace-nowrap">{p.title}</h3>
        {p.remark && <span className={cx('text-[13px]', TEXT[p.remark.tone])}>{p.remark.text}</span>}
        {!p.remark && already && state === 'idle' && <span className="text-[13px] text-soft">Already live</span>}
        </div>
        <div className="ml-auto flex items-center gap-1">
          {state === 'done' && <Check size={18} strokeWidth={2} className="text-ok animate-[settle_260ms_var(--ease-out)]" aria-label="Done" />}
          {state === 'failed' && <X size={18} strokeWidth={2} className="text-bad" aria-label="Failed" />}
          {p.actions}
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3">
        {p.next ? (
          <>
            {p.now && !already && <><Version text={liveVersion(p.now)} dim={!p.kept} label={`Now ${refName(p.now)}`} /><ArrowRight size={18} strokeWidth={1.5} className="text-muted" aria-label="to" /></>}
            <Version text={version(p.next.tag) ?? p.next.tag ?? 'Latest'} dim={p.kept} />
          </>
        ) : p.now ? <Version text={liveVersion(p.now)} /> : <span className="text-bad">Folder not found or not a git repository</span>}
      </div>

      <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
        <Mono className="text-xs text-soft">{p.next ? (p.next.tag ?? p.next.branch) : p.now && refName(p.now)}</Mono>
        <Mono className="text-xs text-muted">{p.folder}</Mono>
      </div>
      {!p.next && p.now && <p className="mt-1 truncate text-[13px] text-soft" title={p.now.subject}>{liveVersion(p.now) !== sha(p.now) && <><Mono className="text-xs">{sha(p.now)}</Mono> </>}{p.now.subject}</p>}
      {p.service && <p className="mt-2 flex items-center gap-2 text-xs"><Dot tone={p.service.tone} /><Mono className="text-xs text-soft">{p.service.name}</Mono><span className={cx(TEXT[p.service.tone], p.service.tone === 'ok' && 'text-muted!')}>{p.service.text}</span></p>}
      {p.detail}
      {state === 'active' && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden"><span className="block h-full w-2/5 bg-run animate-[sweep_1.5s_ease-in-out_infinite]" /></span>}
    </div>
  )
}

const Version = ({ text, dim, label }: { text: string; dim?: boolean; label?: string }) => (
  <span title={label} className={cx('display text-[26px] break-all tabular-nums transition-colors duration-300', dim && 'text-muted')}>{text}</span>
)

const WIRE: Partial<Record<PartState, string>> = { done: 'var(--ok)', failed: 'var(--bad)' }

function Wires({ states }: { states: PartState[] }) {
  const ref = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current!
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const { w, h } = size
  return (
    <div className="relative max-lg:hidden">
      <svg ref={ref} aria-hidden className="absolute inset-0 size-full">
        {w > 0 && states.map((state, i) => {
          const from = h / 2
          const to = (h * (i + 0.5)) / states.length
          const d = `M0 ${from} C ${w / 2} ${from} ${w / 2} ${to} ${w} ${to}`
          return (
            <g key={i}>
              <path d={d} pathLength={1} className="wire" style={{ stroke: WIRE[state], animationDelay: `${i * 70}ms` }} />
              {state === 'active' && <path key={`${w}x${h}`} d={d} pathLength={1} className="wire-live" />}
            </g>
          )
        })}
      </svg>
    </div>
  )
}
