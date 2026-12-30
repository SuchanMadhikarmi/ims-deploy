import { FileText, RefreshCw, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'wouter'
import type { Environment, RepoInfo, ServiceInfo } from '../../../shared/types.ts'
import { api, useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { ServiceLogs } from '../components/ServiceLogs.tsx'
import { Button, Dot, IconButton, Modal, Mono, Notice, PageTitle, Panel, Pill } from '../components/ui.tsx'
import { ago, refName, sha } from '../format.ts'

export function EnvironmentsPage() {
  const { state, reload: reloadState } = useAppState()
  const { data, error, loading, reload } = useApi<Environment[]>('/environments', 30_000)
  const [logs, setLogs] = useState<string | null>(null)
  const [restart, setRestart] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const doRestart = async (name: string) => {
    setBusy(true)
    try {
      const r = await api<{ ok: boolean; info: ServiceInfo }>(`/services/${name}/restart`, 'POST')
      setResult({ ok: r.ok, text: r.ok ? `${name} restarted and is running.` : `${name} did not restart properly. It is ${r.info.state} (${r.info.sub}). Open its logs to see why.` })
    } catch (e) {
      // Restarting nginx cuts the connection that carries this very answer.
      const cut = name === 'nginx' && (e as { status?: number }).status !== 409
      setResult(cut ? { ok: true, text: 'nginx is restarting. Its status shows in the sidebar.' } : { ok: false, text: (e as Error).message })
    }
    setBusy(false)
    setRestart(null)
    void reload()
    reloadState()
  }
  const service = (s: ServiceInfo) => (
    <ServiceRow key={s.name} s={s} locked={!!state.active} onLogs={() => setLogs(s.name)} onRestart={() => (setResult(null), setRestart(s.name))} />
  )
  return (
    <>
      <PageTitle title="Environments">
        <Button onClick={() => setLogs('nginx')}>nginx logs</Button>
        <Button onClick={() => (setResult(null), setRestart('nginx'))} disabled={!!state.active}>Restart nginx</Button>
        <Button onClick={reload} disabled={loading}><RefreshCw size={15} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />Refresh</Button>
      </PageTitle>
      <div className="space-y-4">
        {result && <Notice tone={result.ok ? 'ok' : 'bad'}>{result.text}</Notice>}
        {error && <Notice tone="bad">{error}</Notice>}
        {!data && !error && <p className="text-soft">Loading</p>}
        {data?.map((e) => {
          const drift = e.backend && e.lb && e.backend.sha !== e.lb.sha
          return (
            <Panel key={e.site.id}>
              <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-5 py-3">
                <h2><Mono className="text-sm">{e.site.domain}</Mono></h2>
                <Pill tone="muted">{e.site.match || 'default'}</Pill>
                {drift && <Pill tone="warn" dot>Load-balance copy is on a different version</Pill>}
                <Link href={`/?site=${e.site.id}`} className="ml-auto inline-flex h-7 items-center rounded-md border border-line-strong px-2.5 text-[13px] transition-colors hover:bg-raised">Deploy</Link>
              </header>
              <div className="grid gap-x-8 gap-y-6 p-5 md:grid-cols-2 xl:grid-cols-3">
                <Repo name="Backend" folder={e.site.backendFolder} info={e.backend}>{e.backendService && service(e.backendService)}</Repo>
                {e.site.lbFolder && <Repo name="Load-balance copy" folder={e.site.lbFolder} info={e.lb} warn={!!drift}>{e.lbService && service(e.lbService)}</Repo>}
                <Repo name="Frontend" folder={e.site.frontendFolder} info={e.frontend}>
                  {e.site.fixIndex && <p className="text-[13px] text-soft">base href {e.baseHref ? <Mono className="text-ink">{e.baseHref}</Mono> : <span className="text-bad">not found in index.html</span>}</p>}
                </Repo>
              </div>
            </Panel>
          )
        })}
      </div>
      <ServiceLogs name={logs} onClose={() => setLogs(null)} />
      <Modal
        open={!!restart} onClose={() => !busy && setRestart(null)} title={<>Restart <Mono className="text-[15px]">{restart}</Mono>?</>}
        description={restart === 'nginx' ? 'Every site on this server is briefly unavailable. The configuration is tested first.' : 'The site is unavailable until the service is back up.'}
        footer={<>
          <Button onClick={() => setRestart(null)} disabled={busy}>Cancel</Button>
          <Button kind="primary" disabled={busy} onClick={() => restart && doRestart(restart)}>{busy ? 'Restarting' : 'Restart'}</Button>
        </>}
      />
    </>
  )
}

function Repo({ name, folder, info, warn, children }: { name: string; folder: string; info: RepoInfo | null; warn?: boolean; children?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-baseline gap-x-2.5"><h3 className="text-[13px] font-medium">{name}</h3><Mono className="text-xs text-muted">{folder}</Mono></div>
      {info ? (
        <>
          <Mono className={warn ? 'text-warn' : ''} title={info.tags.join(', ')}>{refName(info)}</Mono>
          <p className="mt-1 text-[13px] text-soft"><Mono className="text-xs">{sha(info)}</Mono> <span className="break-words">{info.subject}</span> <span className="whitespace-nowrap text-muted">{ago(info.time)}</span></p>
        </>
      ) : <p className="text-[13px] text-bad">Folder not found or not a git repository.</p>}
      <div className="mt-3">{children}</div>
    </div>
  )
}

function ServiceRow({ s, locked, onLogs, onRestart }: { s: ServiceInfo; locked: boolean; onLogs: () => void; onRestart: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border py-1 pr-1 pl-3">
      <Dot tone={s.state === 'active' ? 'ok' : 'bad'} />
      <div className="min-w-0 flex-1 py-0.5">
        <Mono className="block text-xs">{s.name}</Mono>
        <span className="text-xs text-muted">{s.exists ? `${s.state} (${s.sub})` : 'Service does not exist'}</span>
      </div>
      <IconButton label={`Logs of ${s.name}`} onClick={onLogs}><FileText size={15} strokeWidth={1.5} /></IconButton>
      <IconButton label={`Restart ${s.name}`} onClick={onRestart} disabled={locked || !s.exists}><RotateCw size={15} strokeWidth={1.5} /></IconButton>
    </div>
  )
}
