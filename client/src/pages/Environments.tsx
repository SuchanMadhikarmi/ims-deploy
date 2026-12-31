import { FileText, RefreshCw, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'wouter'
import type { Environment, ServiceInfo } from '../../../shared/types.ts'
import { api, useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { serviceLine } from '../components/parts.ts'
import { Schematic, type Part } from '../components/Schematic.tsx'
import { ServiceLogs } from '../components/ServiceLogs.tsx'
import { SiteTile } from '../components/SiteTile.tsx'
import { Button, IconButton, Modal, Mono, Notice, PageTitle } from '../components/ui.tsx'
import { ago } from '../format.ts'

export function EnvironmentsPage() {
  const { state, reload: reloadState } = useAppState()
  const admin = state.role === 'admin'
  const { data, error, loading, reload } = useApi<Environment[]>('/environments', 30_000)
  const [selected, setSelected] = useState<string | null>(null)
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
  const e = data?.find((x) => x.site.id === selected) ?? data?.[0]
  const controls = (s: ServiceInfo | null) => s && (
    <>
      <IconButton label={`Logs of ${s.name}`} onClick={() => setLogs(s.name)}><FileText size={16} strokeWidth={1.5} /></IconButton>
      {admin && <IconButton label={`Restart ${s.name}`} disabled={!!state.active || !s.exists} onClick={() => (setResult(null), setRestart(s.name))}><RotateCw size={16} strokeWidth={1.5} /></IconButton>}
    </>
  )
  const parts = (e: Environment): Part[] => {
    const drift = e.backend && e.lb && e.backend.sha !== e.lb.sha
    const list: Part[] = [
      {
        key: 'frontend', title: 'Frontend', folder: e.site.frontendFolder, now: e.frontend,
        detail: e.site.fixIndex && <p className="mt-2 text-xs text-soft">Base href {e.baseHref ? <Mono className="text-xs text-ink">{e.baseHref}</Mono> : <span className="text-bad">not found in index.html</span>}</p>,
      },
      { key: 'backend', title: 'Backend', folder: e.site.backendFolder, now: e.backend, service: e.backendService ? serviceLine(e.backendService) : undefined, actions: controls(e.backendService) },
    ]
    if (e.site.lbFolder) list.push({
      key: 'lb', title: 'Load-balance copy', folder: e.site.lbFolder, now: e.lb, service: e.lbService ? serviceLine(e.lbService) : undefined, actions: controls(e.lbService),
      remark: drift ? { tone: 'warn', text: 'Different version from the backend' } : undefined,
    })
    return list.map((p) => ({ ...p, state: !p.now || p.service?.tone === 'bad' ? 'failed' : 'idle' }))
  }
  const up = state.nginx === 'active'
  return (
    <>
      <PageTitle title="Environments">
        <Button onClick={reload} disabled={loading}><RefreshCw size={15} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />Refresh</Button>
      </PageTitle>
      {result && <div className="mb-4"><Notice tone={result.ok ? 'ok' : 'bad'}>{result.text}</Notice></div>}
      {error && <div className="mb-4"><Notice tone="bad">{error}</Notice></div>}
      {!data && !error && <p className="text-soft">Loading</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {data?.map((x) => <SiteTile key={x.site.id} e={x} selected={x === e} onClick={() => setSelected(x.site.id)} />)}
      </div>
      {e && (
        <section className="mt-10">
          <header className="mb-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <h2 className="display text-[22px] break-words sm:text-[26px]">{e.site.domain}</h2>
              <p className="mt-1.5 text-soft">{e.site.match ? `Used for branches containing "${e.site.match}"` : 'Default profile'}. Last commit {ago(Math.max(e.backend?.time ?? 0, e.frontend?.time ?? 0))}.</p>
            </div>
            <Link href={`/?site=${e.site.id}`} className="inline-flex h-10 items-center rounded-lg bg-cta px-5 font-medium text-cta-ink transition-[background-color,transform] hover:bg-cta-hover active:scale-[0.98]">Deploy this site</Link>
          </header>
          <Schematic
            key={e.site.id} parts={parts(e)}
            proxy={{
              tone: up ? 'ok' : 'bad', text: up ? 'running' : state.nginx,
              actions: <>
                <IconButton label="Logs of nginx" onClick={() => setLogs('nginx')}><FileText size={16} strokeWidth={1.5} /></IconButton>
                {admin && <IconButton label="Restart nginx" disabled={!!state.active} onClick={() => (setResult(null), setRestart('nginx'))}><RotateCw size={16} strokeWidth={1.5} /></IconButton>}
              </>,
            }}
          />
        </section>
      )}
      <ServiceLogs name={logs} onClose={() => setLogs(null)} />
      <Modal
        open={!!restart} onClose={() => !busy && setRestart(null)} title={`Restart ${restart}?`}
        description={restart === 'nginx' ? 'Every site on this server is briefly unavailable. The configuration is tested first.' : 'The site is unavailable until the service is back up.'}
        footer={<>
          <Button onClick={() => setRestart(null)} disabled={busy}>Cancel</Button>
          <Button kind="primary" disabled={busy} onClick={() => restart && doRestart(restart)}>{busy ? 'Restarting' : 'Restart'}</Button>
        </>}
      />
    </>
  )
}
