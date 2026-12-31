import { useMemo, useState } from 'react'
import { Link, useSearch } from 'wouter'
import type { Deployment, LogLine, Status } from '../../../shared/types.ts'
import { useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { LogView } from '../components/LogView.tsx'
import { Button, Dot, Modal, Mono, Notice, PageTitle, Panel, Pill, Segmented } from '../components/ui.tsx'
import { dateTime, dayName, duration, refName, sha, STATUS, timeOfDay, version } from '../format.ts'
import { Steps } from './Live.tsx'

const TONE = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad', run: 'text-run', muted: 'text-soft' }
const FILTERS = [['all', 'All'], ['success', 'Succeeded'], ['problem', 'With problems']] as const

export function HistoryPage() {
  const { state } = useAppState()
  const { data, error } = useApi<Deployment[]>('/deployments', state.active ? 3000 : 30_000)
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all')
  const [search, setSearch] = useState(new URLSearchParams(useSearch()).get('q') ?? '')
  const [limit, setLimit] = useState(50)
  const [open, setOpen] = useState<number | null>(null)

  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    const problem: Status[] = ['partial', 'failed', 'interrupted', 'paused']
    return (data ?? []).filter((d) => {
      if (filter === 'success' && d.status !== 'success') return false
      if (filter === 'problem' && !problem.includes(d.status)) return false
      const text = [`#${d.id}`, d.user, d.mode, d.plan.domain, ...targets(d).flatMap((t) => [t.folder, t.branch, t.tag])].join(' ').toLowerCase()
      return words.every((w) => text.includes(w))
    })
  }, [data, filter, search])
  const days = useMemo(() => [...Map.groupBy(rows.slice(0, limit), (d) => dayName(d.createdAt))], [rows, limit])

  return (
    <>
      <PageTitle title="History">
        <input value={search} onChange={(e) => (setSearch(e.target.value), setLimit(50))} aria-label="Search history" placeholder="Search site, version or person" className="h-9 w-64 rounded-lg bg-raised px-3.5 text-[13px]" />
        <Segmented label="Filter by result" value={filter} options={FILTERS} onChange={setFilter} />
      </PageTitle>
      {error && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
      {days.map(([day, list]) => (
        <section key={day} className="mb-8">
          <h2 className="mb-3 text-[15px]">{day}</h2>
          <Panel className="overflow-hidden">
            {list.map((d) => (
              <button
                key={d.id} type="button" onClick={() => setOpen(d.id)} aria-label={`Open deployment ${d.id}, ${STATUS[d.status].label}`}
                className="grid w-full grid-cols-[1fr_auto] items-center gap-x-6 gap-y-3 border-line px-5 py-4 text-left transition-colors not-first:border-t hover:bg-raised md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_96px]"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{d.plan.domain ?? targets(d)[0]?.folder}</span>
                  <span className="mt-0.5 flex items-center gap-2 text-[13px]"><Dot tone={STATUS[d.status].tone} live={d.status === 'running'} /><span className={d.status === 'success' ? 'text-soft' : TONE[STATUS[d.status].tone]}>{STATUS[d.status].label}</span><span className="text-muted">#{d.id} by {d.user}</span></span>
                </span>
                {(['frontend', 'backend'] as const).map((k) => {
                  const t = d.plan[k]
                  return (
                    <span key={k} className="min-w-0 max-md:order-last max-md:col-span-2">
                      {t && <><span className="display block truncate text-lg tabular-nums">{version(t.tag) ?? t.tag ?? 'Latest'}</span><span className="block truncate text-xs text-muted">{k === 'frontend' ? 'Frontend' : 'Backend'} <Mono className="text-xs">{t.branch}</Mono></span></>}
                    </span>
                  )
                })}
                <span className="text-right text-[13px] tabular-nums"><span className="block">{timeOfDay(d.createdAt)}</span><span className="block text-muted">{d.endedAt ? duration(d.endedAt - d.createdAt) : 'Now'}</span></span>
              </button>
            ))}
          </Panel>
        </section>
      ))}
      {!rows.length && <p className="py-16 text-center text-soft">{!data ? 'Loading' : data.length ? 'No deployments match.' : <>No deployments yet. <Link href="/" className="text-ink underline underline-offset-4">Start the first one</Link></>}</p>}
      {rows.length > limit && <div className="text-center"><Button onClick={() => setLimit(limit + 50)}>Show 50 more</Button></div>}
      <Details id={open} onClose={() => setOpen(null)} />
    </>
  )
}

const targets = (d: Deployment) => [d.plan.backend, d.plan.lb, d.plan.frontend].filter((t) => t !== null)

function Details({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { data, error } = useApi<{ deployment: Deployment; log: LogLine[] }>(id ? `/deployments/${id}` : null)
  const d = data?.deployment
  const changes = d?.steps.filter((s) => s.before) ?? []
  return (
    <Modal
      side open={id !== null} onClose={onClose} title={`Deployment #${id ?? ''}`}
      description={d && `${d.user}, ${dateTime(d.createdAt)}`}
      footer={d && <>
        <Link href={`/deployments/${d.id}`} className="inline-flex h-10 items-center rounded-lg bg-raised px-5 transition-colors hover:bg-thumb">Open full page</Link>
        <Link href={`/?from=${d.id}`} className="inline-flex h-10 items-center rounded-lg bg-cta px-5 font-medium text-cta-ink transition-colors hover:bg-cta-hover">Redeploy this version</Link>
      </>}
    >
      {error && <Notice tone="bad">{error}</Notice>}
      {!d && !error && <p className="text-soft">Loading</p>}
      {d && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3"><Pill tone={STATUS[d.status].tone} dot>{STATUS[d.status].label}</Pill>{d.plan.domain && <Mono>{d.plan.domain}</Mono>}</div>
          {d.summary && <p className="text-[13px] text-soft">{d.summary}</p>}
          {changes.length > 0 && (
            <section>
              <h3 className="mb-2 text-[13px] font-medium">Before and after</h3>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-[13px]">
                  <thead className="text-muted"><tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-normal"><th>Folder</th><th>Before</th><th>After</th></tr></thead>
                  <tbody>
                    {changes.map((s) => (
                      <tr key={s.key} className="border-t align-top [&>td]:px-3 [&>td]:py-2">
                        <td><Mono className="text-xs">{d.plan[s.key as 'backend' | 'lb' | 'frontend']!.folder}</Mono></td>
                        {[s.before, s.after].map((r, i) => <td key={i}>{r ? <><Mono className="block text-xs">{refName(r)}</Mono><Mono className="text-xs text-muted">{sha(r)}</Mono></> : <span className="text-muted">Not updated</span>}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {d.message && <section><h3 className="mb-2 text-[13px] font-medium">Pasted message</h3><pre className="rounded-lg border bg-well p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-soft">{d.message}</pre></section>}
          <section><h3 className="mb-2 text-[13px] font-medium">Steps</h3><Steps d={d} /></section>
          <section><h3 className="mb-2 text-[13px] font-medium">Log</h3><LogView log={data.log} className="h-96" /></section>
        </div>
      )}
    </Modal>
  )
}
