import { Check, Circle, CircleSlash, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'wouter'
import type { Decision, Deployment, LogLine, ServiceInfo, Step, StepKey } from '../../../shared/types.ts'
import { api, ApiError, useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { LogView } from '../components/LogView.tsx'
import { planParts, stateText } from '../components/parts.ts'
import { Schematic, type Part, type PartState } from '../components/Schematic.tsx'
import { JournalLines, ServiceLogs } from '../components/ServiceLogs.tsx'
import { Button, cx, Dot, Modal, Mono, Notice, Panel, Pill } from '../components/ui.tsx'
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

const DOING: Record<StepKey, string> = {
  check: 'Checking branches, tags and services', backend: 'Updating the backend', lb: 'Updating the load-balance copy',
  frontend: 'Updating the frontend', restart: 'Restarting services',
  verify: 'Watching the services',
}
function headline(d: Deployment, down: number): string {
  if (d.status === 'running') return DOING[d.steps.find((s) => s.state === 'running')?.key ?? 'check']
  if (d.status === 'paused' && d.steps.at(-1)!.key === 'verify' && d.steps.at(-1)!.state === 'failed') return 'A service stopped'
  if (d.status === 'paused') return `${d.steps.findLast((s) => s.state === 'failed')!.title} failed`
  if (d.status === 'success' && down) return down === 1 ? 'Deployed, but a service is down' : `Deployed, but ${down} services are down`
  if (d.status === 'success') return 'Deployed and running'
  return STATUS[d.status].label
}

export function LivePage({ id }: { id: number }) {
  const { d, log, error, skew, refresh } = useDeployment(id)
  const { reload } = useAppState()
  const [step, setStep] = useState<StepKey | null>(null)
  const [journal, setJournal] = useState<string | null>(null)
  const ended = d !== null && !live(d)
  const now = useApi<ServiceInfo[]>(ended ? `/deployments/${id}/services` : null, 5000)
  const status = d?.status
  useEffect(() => {
    reload()
  }, [status, reload])
  if (!d) return error ? <Notice tone="bad">{error}</Notice> : <p className="text-soft">Loading</p>

  const s = STATUS[d.status]
  const title = headline(d, now.data?.filter((x) => x.state !== 'active').length ?? 0)
  const opened = d.health.find((h) => h.name === journal)
  return (
    <>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-soft"><Pill tone={s.tone} dot live={d.status === 'running'}>{s.label}</Pill>Deployment #{d.id} by {d.user}, {dateTime(d.createdAt)}</p>
          <h1 key={title} className="display mt-4 text-[32px] animate-[settle_260ms_var(--ease-out)] sm:text-[40px]">{title}</h1>
          <p className="mt-2 text-base text-soft">{live(d) ? d.plan.domain : d.summary}</p>
        </div>
        <Elapsed d={d} skew={skew} />
      </div>
      {error && <div className="mb-4"><Notice tone="warn">{error} The deployment keeps running. Trying again.</Notice></div>}
      <Progress d={d} selected={step} onSelect={(k) => setStep(k === step ? null : k)} />
      <div className="mt-8 space-y-6">
        {d.status === 'paused' && <DecisionBar d={d} onDone={refresh} />}
        {ended && <ServiceStatus services={now.data} error={now.error} />}
        <Schematic {...liveSchematic(d, now.data, setJournal)} />
        {!live(d) && (
          <div className="flex flex-wrap gap-2">
            <LinkButton href="/" primary>New deployment</LinkButton>
            <LinkButton href={`/?from=${d.id}`}>Redeploy</LinkButton>
          </div>
        )}
        <LogView log={log} step={step} stepTitle={d.steps.find((x) => x.key === step)?.title} onClearStep={() => setStep(null)} className="h-[440px]" />
      </div>
      <Modal side open={!!opened} onClose={() => setJournal(null)} title={journal} description="The last journal lines, taken when the service was last checked">
        <JournalLines lines={opened?.log} />
      </Modal>
    </>
  )
}

const LinkButton = ({ href, primary, children }: { href: string; primary?: boolean; children: React.ReactNode }) => (
  <Link href={href} className={cx('inline-flex h-10 items-center rounded-lg px-5 transition-[background-color,transform] active:scale-[0.98]', primary ? 'bg-cta font-medium text-cta-ink hover:bg-cta-hover' : 'bg-raised hover:bg-thumb')}>{children}</Link>
)

/** Turns the deployment's steps and health checks into the state of each part of the drawing. */
function liveSchematic(d: Deployment, now: ServiceInfo[] | undefined, openJournal: (name: string) => void): React.ComponentProps<typeof Schematic> {
  const stepOf = (key: StepKey) => d.steps.find((s) => s.key === key)
  const restart = stepOf('restart')!
  const healthOf = (name: string) => {
    const h = d.health.find((x) => x.name === name)
    const current = now?.find((x) => x.name === name)
    return h && current ? { ...h, ...current, ok: h.ok && current.state === 'active' } : h
  }
  const next = d.plan.services.find((n) => !healthOf(n))
  const journal = (name: string) => healthOf(name) && <button type="button" onClick={() => openJournal(name)} className="rounded-md px-2 py-1 text-xs text-soft transition-colors hover:bg-thumb hover:text-ink">Journal</button>

  const parts = planParts(d.plan, (key) => stepOf(key)?.before ?? null).map((p): Part => {
    const step = stepOf(p.key)!
    const h = p.service && healthOf(p.service.name)
    const restarting = step.state === 'done' && restart.state === 'running' && p.service?.name === next
    const state: PartState =
      step.state === 'failed' || (h && !h.ok) ? 'failed'
        : step.state === 'running' || restarting ? 'active'
          : step.state === 'done' ? (p.service && !h ? 'waiting' : 'done')
            : step.state === 'skipped' ? 'skipped' : 'waiting'
    const note = step.notes.at(-1)
    const remark: Part['remark'] =
      step.state === 'failed' ? { tone: 'bad', text: note === 'Skipped by choice' ? 'Failed, skipped' : 'Failed' }
        : step.state === 'skipped' ? { tone: 'muted', text: 'Skipped' }
          : step.state === 'running' ? { tone: 'run', text: note ?? 'Updating' }
            : restarting ? { tone: 'run', text: 'Restarting' }
              : step.state === 'done' && !h && p.service ? { tone: 'muted', text: 'Updated, not restarted yet' } : undefined
    return {
      ...p, state, remark, kept: step.state === 'failed' || step.state === 'skipped',
      service: p.service && (h
        ? { name: p.service.name, tone: h.ok ? 'ok' : 'bad', text: h.ok ? `running, PID ${h.pid}${h.memory === null ? '' : `, ${memory(h.memory)}`}` : stateText(h) }
        : { ...p.service, text: live(d) ? 'will restart' : 'not restarted' }),
      actions: p.service && journal(p.service.name),
      detail: step.before && step.after && (
        <p className="mt-2 text-xs text-soft tabular-nums">
          {step.after.sha === step.before.sha ? <>Commit <Mono className="text-xs">{sha(step.after)}</Mono>, no change</> : <>Commit <Mono className="text-xs">{sha(step.before)}</Mono> to <Mono className="text-xs text-ink">{sha(step.after)}</Mono></>}
          {step.notes.includes('Previous version restored') && <span className="text-warn">. Previous version restored</span>}
        </p>
      ),
    }
  })
  const n = healthOf('nginx')
  const active = restart.state === 'running' && next === 'nginx'
  return {
    parts,
    proxy: {
      state: n ? (n.ok ? 'done' : 'failed') : active ? 'active' : 'waiting',
      tone: n ? (n.ok ? 'ok' : 'bad') : active ? 'run' : 'muted',
      text: n ? (n.ok ? 'running' : n.state === 'active' ? 'not restarted' : stateText(n)) : active ? 'restarting' : live(d) ? 'will restart' : 'not restarted',
      actions: journal('nginx'),
    },
  }
}

/** The services of this site at this moment. A service can still stop long after a deployment went well. */
function ServiceStatus({ services, error }: { services?: ServiceInfo[]; error?: string }) {
  const [logs, setLogs] = useState<string | null>(null)
  const down = services?.filter((s) => s.state !== 'active').length ?? 0
  return (
    <Panel className={cx('overflow-hidden', down > 0 && 'ring-bad/50!')}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 px-5 pt-4 pb-3">
        <h2 className="text-[15px] font-medium">Service status</h2>
        <p className="text-[13px] text-muted">Right now, checked every 5 seconds</p>
      </div>
      {error && <div className="px-5 pb-4"><Notice tone="warn">{error} Trying again.</Notice></div>}
      {!services && !error && <p className="px-5 pb-4 text-soft">Loading</p>}
      <ul>
        {services?.map((s) => {
          const up = s.state === 'active'
          return (
            <li key={s.name} data-service={s.name} className={cx('grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-0.5 border-t px-5 py-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]', !up && 'bg-bad/5')}>
              <p className="flex min-w-0 items-center gap-2.5"><Dot tone={up ? 'ok' : 'bad'} /><Mono>{s.name}</Mono></p>
              <p className={cx('text-[13px] max-md:order-last max-md:col-span-2', up ? 'text-ok' : 'text-bad')}>{s.exists ? stateText(s) : 'does not exist'}</p>
              <p className="text-[13px] text-soft tabular-nums max-md:order-last max-md:col-span-2">{up ? `Started ${s.since ? ago(s.since) : ''}, PID ${s.pid}` : 'Open the logs to see why'}</p>
              <Button small kind={up ? 'quiet' : 'secondary'} onClick={() => setLogs(s.name)}>Logs</Button>
            </li>
          )
        })}
      </ul>
      <ServiceLogs name={logs} onClose={() => setLogs(null)} />
    </Panel>
  )
}

/** One segment per step. Choosing a segment filters the log. */
function Progress({ d, selected, onSelect }: { d: Deployment; selected: StepKey | null; onSelect: (k: StepKey) => void }) {
  const bar: Record<Step['state'], string> = { pending: 'bg-raised', running: 'bg-run/25', done: 'bg-ok', failed: 'bg-bad', skipped: 'bg-raised' }
  return (
    <ol className="flex gap-1.5">
      {d.steps.map((s) => (
        <li key={s.key} className="min-w-0 flex-1">
          <button type="button" aria-pressed={selected === s.key} title={`Show only "${s.title}" in the log`} onClick={() => onSelect(s.key)} className="group block w-full text-left">
            <span className={cx('block h-1 overflow-hidden rounded-full transition-colors duration-500', bar[s.state])}>
              {s.state === 'running' && <span className="block h-full w-2/5 rounded-full bg-run animate-[sweep_1.5s_ease-in-out_infinite]" />}
            </span>
            <span className={cx('mt-2.5 flex items-baseline gap-2 text-[13px] transition-colors group-hover:text-ink', s.state === 'pending' || s.state === 'skipped' ? 'text-muted' : 'text-ink', selected === s.key && 'underline underline-offset-4')}>
              <span className="truncate max-sm:text-xs">{s.title}<span className="sr-only">, {s.state}</span></span>
              {s.startedAt && s.endedAt && <span className="text-xs text-muted tabular-nums max-md:hidden">{((s.endedAt - s.startedAt) / 1000).toFixed(1)} s</span>}
            </span>
          </button>
        </li>
      ))}
    </ol>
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
  return <span role="timer" aria-label="Elapsed time" className="display text-[44px] tabular-nums sm:text-[64px]">{duration((d.endedAt ?? Date.now() + skew) - d.createdAt, true)}</span>
}

const ICON = {
  pending: [Circle, 'text-muted'], running: [LoaderCircle, 'text-run animate-spin'], done: [Check, 'text-ok'],
  failed: [X, 'text-bad'], skipped: [CircleSlash, 'text-muted'],
} as const

export function Steps({ d }: { d: Deployment }) {
  return (
    <ol>
      {d.steps.map((s, i) => {
        const [Icon, color] = ICON[s.state]
        return (
          <li key={s.key} className="flex gap-3 py-2">
            <span className="flex flex-col items-center">
              <Icon size={16} strokeWidth={s.state === 'pending' ? 1.5 : 2} className={cx('mt-0.5 shrink-0', color)} />
              {i < d.steps.length - 1 && <span aria-hidden className="mt-1.5 -mb-2.5 w-px flex-1 bg-line-strong" />}
            </span>
            <span className="min-w-0 flex-1 pb-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className={cx('font-medium', s.state === 'pending' && 'text-soft')}>{s.title}<span className="sr-only">, {s.state}</span></span>
                {s.startedAt && s.endedAt && <span className="text-xs text-muted tabular-nums">{((s.endedAt - s.startedAt) / 1000).toFixed(1)} s</span>}
              </span>
              <StepDetail d={d} s={s} />
            </span>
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
  const down = failed.key === 'restart' || failed.key === 'verify' ? d.health.find((h) => !h.ok) : undefined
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
    <Panel className="p-6 ring-bad/50!">
      <h2 className="sr-only">What to do next</h2>
      <p className="text-[15px] break-words text-bad">{failed.error}</p>
      {failed.notes.includes('Previous version restored') && <p className="mt-2 flex items-center gap-2 text-[13px]"><Dot tone="ok" />The previous version of the site is back in place.</p>}
      {d.choices.includes('continue') && <p className="mt-2 text-[13px] text-soft">{next[failed.key]}</p>}
      {failed.key === 'verify' && <p className="mt-2 text-[13px] text-soft">Retry starts it again and watches it once more. If the new version has a bug, stop here and deploy the previous version.</p>}
      {down && <JournalLines lines={down.log.slice(-8)} className="mt-4 max-h-52" />}
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
      <div className="mt-5 flex flex-wrap gap-2">
        {d.choices.map((c) => <Button key={c} large kind={c === 'retry' ? 'primary' : c === 'stop' ? 'danger' : 'secondary'} disabled={busy} onClick={() => choose(c)}>{CHOICE[c]}</Button>)}
      </div>
    </Panel>
  )
}
