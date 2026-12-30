import { Check, ChevronDown, Circle, CircleSlash, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'wouter'
import type { Decision, Deployment, Health, LogLine, Step, StepKey } from '../../../shared/types.ts'
import { api, ApiError } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { LogView } from '../components/LogView.tsx'
import { JournalLines } from '../components/ServiceLogs.tsx'
import { Button, cx, Dot, Mono, Notice, Panel, Pill } from '../components/ui.tsx'
import { ago, dateTime, duration, memory, refName, sha, STATUS } from '../format.ts'

type Reply = { deployment: Deployment; log: LogLine[]; now: number }
const live = (d: Deployment | null) => d?.status === 'running' || d?.status === 'paused'

/** Asks for new log lines every second. Survives nginx restarts, page reloads and closed laptops. */
function useDeployment(id: number) {
  const [d, setD] = useState<Deployment | null>(null)
  const [log, setLog] = useState<LogLine[]>([])
  const [error, setError] = useState('')
  const [skew, setSkew] = useState(0)
  const poke = useRef(() => {})
  useEffect(() => {
    let count = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    let turn = 0
    const tick = async () => {
      clearTimeout(timer)
      const mine = ++turn
      try {
        const r = await api<Reply>(`/deployments/${id}?after=${count}`)
        if (stopped || mine !== turn) return
        count += r.log.length
        if (r.log.length) setLog((l) => [...l, ...r.log])
        setD(r.deployment)
        setSkew(r.now - Date.now())
        setError('')
        if (!live(r.deployment)) return
      } catch (e) {
        if (stopped || mine !== turn) return
        setError((e as Error).message)
        if (e instanceof ApiError && (e.status === 404 || e.status === 401)) return
      }
      timer = setTimeout(tick, 1000)
    }
    poke.current = () => void tick()
    void tick()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [id])
  return { d, log, error, skew, refresh: () => poke.current() }
}

export function LivePage({ id }: { id: number }) {
  const { d, log, error, skew, refresh } = useDeployment(id)
  const { reload } = useAppState()
  const [step, setStep] = useState<StepKey | null>(null)
  const status = d?.status
  useEffect(() => {
    reload()
  }, [status, reload])
  if (!d) return error ? <Notice tone="bad">{error}</Notice> : <p className="text-soft">Loading</p>

  const s = STATUS[d.status]
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-xl tabular-nums">Deployment #{d.id}</h1>
        <Pill tone={s.tone} dot live={d.status === 'running'}>{s.label}</Pill>
        {d.plan.domain && <Mono className="text-soft">{d.plan.domain}</Mono>}
        <span className="text-[13px] text-soft">Started by {d.user}, {dateTime(d.createdAt)}</span>
        <Elapsed d={d} skew={skew} />
      </div>
      {error && <div className="mb-4"><Notice tone="warn">{error} The deployment keeps running. Trying again.</Notice></div>}
      <div className="grid items-start gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
        <Steps d={d} selected={step} onSelect={(k) => setStep(k === step ? null : k)} />
        <div className="min-w-0 space-y-6">
          {d.status === 'paused' && <DecisionBar d={d} onDone={refresh} />}
          {!live(d) && <Result d={d} />}
          {d.health.length > 0 && <div className="grid gap-3 xl:grid-cols-2">{d.health.map((h) => <HealthCard key={h.name} h={h} />)}</div>}
          <LogView log={log} step={step} stepTitle={d.steps.find((x) => x.key === step)?.title} onClearStep={() => setStep(null)} className="h-[480px]" />
        </div>
      </div>
    </>
  )
}

function Elapsed({ d, skew }: { d: Deployment; skew: number }) {
  const [, tick] = useState(0)
  const running = d.endedAt === null
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => tick((n) => n + 1), 100)
    return () => clearInterval(t)
  }, [running])
  return <span role="timer" className="ml-auto text-lg tabular-nums">{duration((d.endedAt ?? Date.now() + skew) - d.createdAt, true)}</span>
}

const ICON = {
  pending: [Circle, 'text-muted'], running: [LoaderCircle, 'text-run animate-spin'], done: [Check, 'text-ok'],
  failed: [X, 'text-bad'], skipped: [CircleSlash, 'text-muted'],
} as const

export function Steps({ d, selected, onSelect }: { d: Deployment; selected?: StepKey | null; onSelect?: (k: StepKey) => void }) {
  return (
    <ol className="rounded-xl border bg-panel p-2">
      {d.steps.map((s, i) => {
        const [Icon, color] = ICON[s.state]
        const body = (
          <>
            <span className="flex flex-col items-center">
              <Icon size={16} strokeWidth={s.state === 'pending' ? 1.5 : 2} className={cx('mt-0.5 shrink-0', color)} />
              {i < d.steps.length - 1 && <span aria-hidden className="mt-1.5 -mb-3 w-px flex-1 bg-line-strong" />}
            </span>
            <span className="min-w-0 flex-1 pb-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className={cx('font-medium', s.state === 'pending' && 'text-soft')}>{s.title}<span className="sr-only">, {s.state}</span></span>
                {s.startedAt && s.endedAt && <span className="text-xs text-muted tabular-nums">{((s.endedAt - s.startedAt) / 1000).toFixed(1)} s</span>}
              </span>
              <StepDetail d={d} s={s} />
            </span>
          </>
        )
        const row = 'flex w-full gap-3 rounded-lg px-3 py-2.5 text-left'
        return (
          <li key={s.key}>
            {onSelect
              ? <button type="button" aria-pressed={selected === s.key} title="Show only this step in the log" onClick={() => onSelect(s.key)} className={cx(row, 'transition-colors hover:bg-raised', selected === s.key && 'bg-raised')}>{body}</button>
              : <div className={row}>{body}</div>}
          </li>
        )
      })}
    </ol>
  )
}

function StepDetail({ d, s }: { d: Deployment; s: Step }) {
  const t = s.key === 'backend' || s.key === 'lb' || s.key === 'frontend' ? d.plan[s.key] : null
  return (
    <span className="mt-1 block space-y-1 text-xs text-soft">
      {t && <Mono className="block text-xs">{t.folder}</Mono>}
      {t && <Mono className="block text-xs text-muted">{t.tag ?? t.branch}</Mono>}
      {s.before && (
        <span className="block tabular-nums" title={`Was on ${refName(s.before)}`}>
          <Mono className="text-xs">{sha(s.before)}</Mono>
          {s.after && (s.after.sha === s.before.sha ? ' (no change)' : <> to <Mono className="text-xs text-ink">{sha(s.after)}</Mono></>)}
        </span>
      )}
      {s.notes.map((n, i) => <span key={i} className={cx('block break-words', /restored|Skipped/.test(n) && 'text-warn')}>{n}</span>)}
      {s.error && <span className="block break-words text-bad">{s.error}</span>}
    </span>
  )
}

const CHOICE: Record<Decision, string> = { retry: 'Retry this step', continue: 'Continue anyway', stop: 'Stop here' }
function DecisionBar({ d, onDone }: { d: Deployment; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const failed = d.steps.findLast((s) => s.state === 'failed')!
  const choose = async (choice: Decision) => {
    setBusy(true)
    setError('')
    await api(`/deployments/${d.id}/decision`, 'POST', { choice }).catch((e: Error) => setError(e.message))
    onDone()
    setBusy(false)
  }
  const next: Partial<Record<StepKey, string>> = {
    backend: 'Continue anyway skips the backend and its load-balance copy, and deploys the frontend.',
    lb: 'Continue anyway leaves the load-balance copy on its old version, so the two will differ.',
    frontend: 'Continue anyway skips the frontend and restarts the backend services.',
  }
  return (
    <Panel className="border-bad/40 p-5">
      <h2 className="text-[15px]">{failed.title} failed</h2>
      <p className="mt-1.5 font-mono text-[13px] break-words text-bad">{failed.error}</p>
      {failed.notes.includes('Previous version restored') && <p className="mt-2 flex items-center gap-2 text-[13px]"><Dot tone="ok" />The previous version of the site is back in place.</p>}
      {d.choices.includes('continue') && <p className="mt-2 text-[13px] text-soft">{next[failed.key]}</p>}
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
      <div className="mt-4 flex flex-wrap gap-2">
        {d.choices.map((c) => <Button key={c} kind={c === 'retry' ? 'primary' : c === 'stop' ? 'danger' : 'secondary'} disabled={busy} onClick={() => choose(c)}>{CHOICE[c]}</Button>)}
      </div>
    </Panel>
  )
}

function Result({ d }: { d: Deployment }) {
  return (
    <Panel className="flex flex-wrap items-center justify-between gap-4 p-5">
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="flex items-center gap-2.5 text-[15px]"><Dot tone={STATUS[d.status].tone} />{d.status === 'success' ? 'Deployed and running' : STATUS[d.status].label}</h2>
        <p className="mt-1 text-[13px] break-words text-soft">{d.summary}</p>
      </div>
      <div className="flex gap-2">
        <Link href={`/?from=${d.id}`} className="inline-flex h-9 items-center rounded-md border border-line-strong px-3.5 transition-colors hover:bg-raised">Redeploy</Link>
        <Link href="/" className="inline-flex h-9 items-center rounded-md border border-line-strong px-3.5 transition-colors hover:bg-raised">New deployment</Link>
      </div>
    </Panel>
  )
}

function HealthCard({ h }: { h: Health }) {
  const [open, setOpen] = useState(!h.ok)
  return (
    <Panel className={cx('min-w-0 p-4', open && 'xl:col-span-2')}>
      <div className="flex items-center justify-between gap-3">
        <Mono className="font-medium">{h.name}</Mono>
        <Pill tone={h.ok ? 'ok' : 'bad'} dot>{h.state} ({h.sub})</Pill>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-soft tabular-nums">
        <span>PID {h.pid || 'none'}</span>
        {h.memory !== null && <span>{memory(h.memory)}</span>}
        {h.since && <span>Started {ago(h.since)}</span>}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ml-auto inline-flex items-center gap-1 hover:text-ink">
          Journal<ChevronDown size={14} strokeWidth={1.5} className={cx('transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {open && <JournalLines lines={h.log} className="mt-3 max-h-60" />}
    </Panel>
  )
}
