import { useMemo, useState } from 'react'
import { Link } from 'wouter'
import type { Deployment, LogLine, Status } from '../../../shared/types.ts'
import { useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { LogView } from '../components/LogView.tsx'
import { Button, Modal, Mono, Notice, PageTitle, Panel, Pill, Segmented } from '../components/ui.tsx'
import { dateTime, duration, refName, sha, STATUS } from '../format.ts'
import { Steps } from './Live.tsx'

const FILTERS = [['all', 'All'], ['success', 'Succeeded'], ['problem', 'With problems']] as const

export function HistoryPage() {
  const { state } = useAppState()
  const { data, error } = useApi<Deployment[]>('/deployments', state.active ? 3000 : 30_000)
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all')
  const [search, setSearch] = useState('')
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

  return (
    <>
      <PageTitle title="History">
        <input value={search} onChange={(e) => (setSearch(e.target.value), setLimit(50))} aria-label="Search history" placeholder="Search site, version or person" className="h-9 w-64 rounded-md border border-line-strong bg-canvas px-3 text-[13px]" />
        <Segmented label="Filter by result" value={filter} options={FILTERS} onChange={setFilter} />
      </PageTitle>
      {error && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
      <Panel className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="text-muted">
            <tr className="[&>th]:px-4 [&>th]:py-2.5 [&>th]:font-normal"><th>#</th><th>Result</th><th>Site</th><th>Versions</th><th>By</th><th>Duration</th><th>Started</th></tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((d) => (
              <tr key={d.id} onClick={() => setOpen(d.id)} className="cursor-pointer border-t align-top transition-colors hover:bg-raised [&>td]:px-4 [&>td]:py-3">
                <td className="tabular-nums"><button type="button" className="underline-offset-4 hover:underline" aria-label={`Open deployment ${d.id}`}>{d.id}</button></td>
                <td><Pill tone={STATUS[d.status].tone} dot live={d.status === 'running'}>{STATUS[d.status].label}</Pill></td>
                <td><Mono className="whitespace-nowrap">{d.plan.domain ?? targets(d)[0]?.folder}</Mono></td>
                <td><Versions d={d} /></td>
                <td className="whitespace-nowrap">{d.user}<span className="block text-xs text-muted">{d.mode === 'smart' ? 'Smart paste' : 'Manual'}</span></td>
                <td className="tabular-nums">{d.endedAt ? duration(d.endedAt - d.createdAt) : ''}</td>
                <td className="whitespace-nowrap tabular-nums">{dateTime(d.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p className="border-t px-4 py-8 text-center text-[13px] text-soft">{!data ? 'Loading' : data.length ? 'No deployments match.' : <>No deployments yet. <Link href="/" className="text-ink underline underline-offset-4">Start the first one</Link></>}</p>}
        {rows.length > limit && <div className="border-t p-3 text-center"><Button small onClick={() => setLimit(limit + 50)}>Show 50 more</Button></div>}
      </Panel>
      <Details id={open} onClose={() => setOpen(null)} />
    </>
  )
}

const targets = (d: Deployment) => [d.plan.backend, d.plan.lb, d.plan.frontend].filter((t) => t !== null)

function Versions({ d }: { d: Deployment }) {
  return (
    <div className="space-y-1">
      {(['backend', 'frontend'] as const).map((k) => {
        const t = d.plan[k]
        return t && <div key={k} className="flex gap-2 whitespace-nowrap"><span className="w-14 text-muted">{k === 'backend' ? 'Backend' : 'Frontend'}</span><Mono className="text-xs leading-5">{t.tag ?? t.branch}</Mono></div>
      })}
    </div>
  )
}

function Details({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { data, error } = useApi<{ deployment: Deployment; log: LogLine[] }>(id ? `/deployments/${id}` : null)
  const d = data?.deployment
  const changes = d?.steps.filter((s) => s.before) ?? []
  return (
    <Modal
      side open={id !== null} onClose={onClose} title={`Deployment #${id ?? ''}`}
      description={d && `${d.user}, ${dateTime(d.createdAt)}`}
      footer={d && <>
        <Link href={`/deployments/${d.id}`} className="inline-flex h-9 items-center rounded-md border border-line-strong px-3.5 transition-colors hover:bg-raised">Open full page</Link>
        <Link href={`/?from=${d.id}`} className="inline-flex h-9 items-center rounded-md bg-cta px-3.5 font-medium text-cta-ink transition-colors hover:bg-cta-hover">Redeploy this version</Link>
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
