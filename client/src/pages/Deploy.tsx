import { ClipboardPaste, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearch } from 'wouter'
import type { Deployment, Environment, ManualInput, Plan, RepoInfo, RepoKind, Scope, ServiceInfo, Site } from '../../../shared/types.ts'
import { buildManualPlan, buildSmartPlan, needsIndexFix, siteForBackend, withServiceSuffix, type SmartResult } from '../../../shared/plan.ts'
import { api, useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { liveIn, planParts } from '../components/parts.ts'
import { Schematic, type Part } from '../components/Schematic.tsx'
import { SiteTile } from '../components/SiteTile.tsx'
import { Button, Combobox, cx, Dot, IconButton, Modal, Mono, Notice, PageTitle, Panel, Pill, Segmented, Switch, type Option } from '../components/ui.tsx'
import { ago, refName, sha } from '../format.ts'

const SCOPES = [['both', 'Both'], ['backend', 'Backend only'], ['frontend', 'Frontend only']] as const
const SAMPLES = [
  ['Normal release', 'frontend: preReleaseWEBPOS-Variant-v0.2.0\nbackend: preReleaseVariantBE-v0.13.0\nPlease update the above channel in: variantqa.himshang.com.np'],
  ['Account release, service fails once', 'Frontend: preReleaseWebAccount-v0.9.0\nBackend: accountBEQA-v1.4.0 3.113.297\nPlease update the above channel in: webredirect.himshang.com.np'],
  ['Service crashes later', 'backend: variantBEQA-v0.1.0\nfrontend: preReleaseWEBPOS-Variant-v0.2.0\nPlease update the above channel in: webredirect.himshang.com.np'],
  ['Broken frontend release', 'frontend: preReleaseWebAccount-v0.9.1\nbackend: accountBEQA-v1.4.0\nPlease update the above channel in: variantqa.himshang.com.np'],
] as const

const EMPTY = { folder: '', branch: '', tag: null, service: '' }
const emptyForm = (): ManualInput => ({ scope: 'both', backend: { ...EMPTY }, lb: { ...EMPTY }, frontend: { folder: '', branch: '', tag: null } })

type Request = { mode: 'smart'; scope: Scope; message: string; siteId: string | null } | { mode: 'manual'; scope: Scope; manual: ManualInput }

export function DeployPage() {
  const { state, reload } = useAppState()
  const [, navigate] = useLocation()
  const query = new URLSearchParams(useSearch())
  const from = query.get('from')
  const siteParam = query.get('site')
  const { data: sites, error: sitesError } = useApi<Site[]>('/sites')
  const { data: envs, error: envsError, reload: reloadEnvs } = useApi<Environment[]>('/environments')
  const [mode, setMode] = useState<'smart' | 'manual'>(from || siteParam ? 'manual' : 'smart')
  const [scope, setScope] = useState<Scope>('both')
  const [message, setMessage] = useState('')
  const [siteId, setSiteId] = useState<string | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [synced, setSynced] = useState(true)
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [prefillError, setPrefillError] = useState('')

  // "Redeploy" and "Deploy" links from other pages fill in the manual form.
  useEffect(() => {
    if (!sites || (!from && !siteParam)) return
    const fill = (f: ManualInput, same: boolean) => {
      setForm(f)
      setScope(f.scope)
      setSynced(same)
      setMode('manual')
    }
    if (from) {
      api<{ deployment: Deployment }>(`/deployments/${Number(from)}`).then(({ deployment: { plan } }) => {
        const e = emptyForm()
        fill(
          { scope: plan.scope, backend: plan.backend ?? e.backend, lb: plan.lb ?? e.lb, frontend: plan.frontend ?? e.frontend },
          !plan.lb || (plan.lb.branch === plan.backend?.branch && plan.lb.tag === plan.backend.tag),
        )
      }, (e: Error) => setPrefillError(e.message))
    } else {
      const s = sites.find((x) => x.id === siteParam)
      if (s) fill({
        scope: 'both',
        backend: { ...EMPTY, folder: s.backendFolder, service: s.backendService },
        lb: { ...EMPTY, folder: s.lbFolder, service: s.lbService },
        frontend: { folder: s.frontendFolder, branch: '', tag: null },
      }, true)
    }
  }, [sites, from, siteParam])

  const manual = useMemo<ManualInput>(
    () => ({ ...form, scope, lb: synced ? { ...form.lb, branch: form.backend.branch, tag: form.backend.tag } : form.lb }),
    [form, scope, synced],
  )
  const smart = useMemo(() => (sites ? buildSmartPlan({ message, scope, siteId }, sites) : null), [message, scope, siteId, sites])
  const result = useMemo(() => (mode === 'smart' ? smart : sites ? buildManualPlan(manual, sites) : null), [mode, smart, manual, sites])
  const plan = result?.plan ?? null
  const started = mode === 'manual' || message.trim() !== ''
  const canReview = !!plan && !state.active

  // Versions change when someone else's deployment ends.
  const busyElsewhere = !!state.active
  useEffect(() => {
    if (!busyElsewhere) void reloadEnvs()
  }, [busyElsewhere, reloadEnvs])

  const latest = useRef({ canReview, review })
  latest.current = { canReview, review }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && latest.current.canReview && !latest.current.review) {
        e.preventDefault()
        setError('')
        setReview(true)
      }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])

  const deploy = async (confirmed: Plan) => {
    setBusy(true)
    setError('')
    const request: Request = mode === 'smart' ? { mode, scope, message, siteId } : { mode, scope, manual }
    try {
      const { id } = await api<{ id: number }>('/deployments', 'POST', { ...request, confirmed })
      reload()
      navigate(`/deployments/${id}`)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
      reload()
    }
  }

  const parts = plan ? planParts(plan, (_key, folder) => liveIn(envs, folder)) : []
  return (
    <>
      <PageTitle title="Deploy">
        <Segmented label="What to deploy" value={scope} options={SCOPES} onChange={setScope} />
        <Segmented label="How to deploy" value={mode} options={[['smart', 'Smart paste'], ['manual', 'Manual']]} onChange={setMode} />
      </PageTitle>
      {(sitesError || prefillError) && <div className="mb-4"><Notice tone="bad">{sitesError ?? prefillError}</Notice></div>}
      <div className="grid items-start gap-6 xl:grid-cols-[400px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          {mode === 'smart'
            ? <SmartForm message={message} onChange={(m) => (setMessage(m), setSiteId(null))} result={smart} scope={scope} demo={state.demo} />
            : <ManualForm form={form} setForm={setForm} scope={scope} sites={sites ?? []} synced={synced} setSynced={setSynced} />}
        </div>

        {!started ? <LiveNow envs={envs} error={envsError} /> : (
          <Panel className="flex min-w-0 flex-col xl:sticky xl:top-8 xl:min-h-[560px]">
            <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-6 pt-6 pb-5">
              <div className="min-w-0">
                <h2 className="display text-[22px] break-words sm:text-[26px]">{plan ? (plan.domain ?? 'This server') : 'Not ready yet'}</h2>
                <p className="mt-1.5 text-soft">{plan ? describe(plan) : 'This is what is still missing.'}</p>
              </div>
              {mode === 'smart' && smart?.site && smart.candidates.length > 1 && (
                <Segmented label="Site profile" value={smart.site.id} options={smart.candidates.map((s) => [s.id, s.match || 'default'] as const)} onChange={setSiteId} />
              )}
            </header>
            <div className="flex-1 space-y-4 px-6 pb-6">
              {mode === 'smart' && smart?.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
              {plan
                ? <Schematic key={plan.services.join()} proxy={{ tone: 'muted', text: 'will restart' }} parts={parts} />
                : <ul className="space-y-3 border-t pt-5">{result?.errors.map((e) => <li key={e} className="flex items-baseline gap-3"><span className="-translate-y-0.5"><Dot tone={mode === 'smart' ? 'bad' : 'muted'} /></span>{e}</li>)}</ul>}
            </div>
            <footer className="flex items-center justify-between gap-4 border-t px-6 py-4">
              <span className="text-[13px] text-muted">{state.active ? 'Locked while a deployment is running' : <span className="max-sm:hidden">Ctrl or ⌘ + Enter</span>}</span>
              <Button kind="primary" large disabled={!canReview} onClick={() => (setError(''), setReview(true))}>Review and deploy</Button>
            </footer>
          </Panel>
        )}
      </div>

      <Modal
        wide open={review && !!plan} onClose={() => !busy && setReview(false)}
        title={plan?.domain ? `Deploy to ${plan.domain}?` : 'Deploy to this server?'}
        description="This changes the live site."
        footer={<>
          <Button large onClick={() => setReview(false)} disabled={busy}>Cancel</Button>
          <Button large kind="primary" onClick={() => plan && deploy(plan)} disabled={busy || !canReview}>{busy ? 'Starting' : 'Deploy now'}</Button>
        </>}
      >
        {plan && <PlanTable parts={parts} plan={plan} />}
        {plan?.frontend?.fixIndex && (
          <p className="mt-4 text-[13px] text-soft">This server's base href is kept. If the frontend update fails, the previous version is put back.</p>
        )}
        {error && <div className="mt-4"><Notice tone="bad">{error}</Notice></div>}
      </Modal>
    </>
  )
}

function describe(plan: Plan): string {
  const names = [plan.frontend && 'the frontend', plan.backend && 'the backend', plan.lb && 'its load-balance copy'].filter((n) => !!n)
  const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!
  return `Updates ${text}, then restarts ${plan.services.length === 1 ? 'nginx' : `${plan.services.length} services`}.`
}

/** The last look before going live: every folder with its exact refs, nothing shortened. */
function PlanTable({ parts, plan }: { parts: Part[]; plan: Plan }) {
  return (
    <div className="border-t">
      {parts.map((p) => (
        <div key={p.key} className="grid gap-x-6 gap-y-1 border-b py-3.5 sm:grid-cols-[210px_1fr]">
          <div><p className="font-medium">{p.title}</p><Mono className="text-xs text-muted">{p.folder}</Mono></div>
          <dl className="grid grid-cols-[52px_1fr] items-baseline gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-muted">Now</dt><dd className="text-soft">{p.now ? <Mono>{refName(p.now)}</Mono> : 'Unknown'}</dd>
            <dt className="text-muted">Branch</dt><dd><Mono>{p.next!.branch}</Mono></dd>
            <dt className="text-muted">Tag</dt><dd>{p.next!.tag ? <Mono>{p.next!.tag}</Mono> : <span className="text-soft">None, uses the latest commit</span>}</dd>
          </dl>
        </div>
      ))}
      <div className="grid gap-x-6 gap-y-1 py-3.5 sm:grid-cols-[210px_1fr]"><p className="font-medium">Restarts</p><Mono className="break-words! leading-6">{plan.services.join(', ')}</Mono></div>
    </div>
  )
}

/** Before a message is pasted, the space shows what is running. Choosing a site starts a manual deployment. */
function LiveNow({ envs, error }: { envs: Environment[] | undefined; error?: string }) {
  const [, navigate] = useLocation()
  return (
    <section className="min-w-0">
      <h2 className="display text-[26px]">Live now</h2>
      <p className="mt-1.5 mb-6 text-soft">Paste a release message, or choose a site to deploy it by hand.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="grid gap-3 sm:grid-cols-2">
        {envs?.map((e) => <SiteTile key={e.site.id} e={e} onClick={() => navigate(`/?site=${e.site.id}`)} />)}
        {!envs && !error && [0, 1, 2, 3].map((i) => <div key={i} className="h-[190px] rounded-2xl bg-panel ring-1 ring-line ring-inset" />)}
      </div>
    </section>
  )
}

function SmartForm({ message, onChange, result, scope, demo }: { message: string; onChange: (m: string) => void; result: SmartResult | null; scope: Scope; demo: boolean }) {
  const canRead = typeof navigator.clipboard?.readText === 'function'
  const paste = () => navigator.clipboard.readText().then(onChange, () => {})
  const p = result?.parsed
  const text = message.trim() !== ''
  const found = [
    ['Domain', p?.domain, !!p?.domainKnown, true],
    ['Frontend', p?.frontend && (p.frontend.tag ?? p.frontend.branch), !!p?.frontend?.branch, scope !== 'backend'],
    ['Backend', p?.backend && (p.backend.tag ?? p.backend.branch), !!p?.backend?.branch, scope !== 'frontend'],
  ] as const
  return (
    <>
      <div className="overflow-hidden rounded-2xl bg-panel ring-1 ring-line-strong transition-shadow ring-inset focus-within:ring-muted">
        <div className="flex items-center justify-between py-3 pr-3 pl-5">
          <label htmlFor="message" className="text-[13px] text-soft">Release message</label>
          <div className="flex gap-1">
            {message && <Button small kind="quiet" onClick={() => onChange('')}>Clear</Button>}
            {canRead && <Button small kind="quiet" onClick={paste}><ClipboardPaste size={15} strokeWidth={1.5} />Paste</Button>}
          </div>
        </div>
        {/* The coloured text sits exactly behind a textarea whose own text is transparent. */}
        <div className="grid font-mono text-[13px] leading-6 *:col-start-1 *:row-start-1 *:min-h-64 *:px-5 *:pt-1 *:pb-5 *:break-words *:whitespace-pre-wrap">
          <div aria-hidden><Highlighted text={message} domain={p?.domainKnown ? p.domain : null} />{'\n'}</div>
          <textarea
            id="message" value={message} onChange={(e) => onChange(e.target.value)} autoFocus spellCheck={false}
            placeholder={'frontend: branch-v0.2.0\nbackend: branch-v0.1.0\nPlease update the above channel in: site.himshang.com.np'}
            className="resize-none overflow-hidden bg-transparent text-transparent caret-ink outline-none"
          />
        </div>
      </div>
      <dl className="grid gap-x-3 gap-y-2.5 px-1 text-[13px] sm:grid-cols-[88px_1fr]">
        {found.map(([name, value, ok, needed]) => (
          <div key={name} className="contents">
            <dt className="flex items-center gap-2 text-soft"><Dot tone={!needed || !text ? 'muted' : ok ? 'ok' : 'bad'} />{name}</dt>
            <dd className={cx('max-sm:pl-4', !needed && 'opacity-50')}>
              {value ? <Mono>{value}</Mono> : <span className={text && needed ? 'text-bad' : 'text-muted'}>{text && needed ? 'Not found' : 'Nothing yet'}</span>}
              {!needed && value && <span className="text-muted"> not deployed</span>}
            </dd>
          </div>
        ))}
      </dl>
      {demo && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-4">
          <span className="text-[13px] text-soft">Demo messages</span>
          {SAMPLES.map(([name, m]) => <Button key={name} small onClick={() => onChange(m)}>{name}</Button>)}
        </div>
      )}
    </>
  )
}

function Highlighted({ text, domain }: { text: string; domain: string | null }) {
  return text.split('\n').map((line, i) => {
    const ref = /^([ \t]*(?:frontend|backend)[ \t]*:[ \t]*)(\S+)(.*)$/i.exec(line)
    const at = domain ? line.toLowerCase().indexOf(domain.toLowerCase()) : -1
    return (
      <span key={i}>
        {i > 0 && '\n'}
        {ref ? <><span className="text-soft">{ref[1]}</span><span className="text-ink underline decoration-ok/60 underline-offset-4">{ref[2]}</span><span className="text-muted">{ref[3]}</span></>
          : at >= 0 ? <><span className="text-soft">{line.slice(0, at)}</span><span className="text-ink underline decoration-ok/60 underline-offset-4">{line.slice(at, at + domain!.length)}</span><span className="text-soft">{line.slice(at + domain!.length)}</span></>
            : <span className="text-soft">{line}</span>}
      </span>
    )
  })
}

// ---- manual -------------------------------------------------------------------

type Refs = { branches: string[]; tags: string[]; info: RepoInfo; fetchError: string | null }

function ManualForm({ form, setForm, scope, sites, synced, setSynced }: {
  form: ManualInput
  setForm: React.Dispatch<React.SetStateAction<ManualInput>>
  scope: Scope
  sites: Site[]
  synced: boolean
  setSynced: (v: boolean) => void
}) {
  const { data: services, error: servicesError } = useApi<ServiceInfo[]>(scope === 'frontend' ? null : '/services')
  const pair = siteForBackend(sites, form.backend.folder)
  const part = <K extends 'backend' | 'lb' | 'frontend'>(key: K) => (v: Partial<ManualInput[K]>) => setForm((f) => ({ ...f, [key]: { ...f[key], ...v } }))

  const pickBackend = (folder: string) => {
    const s = siteForBackend(sites, folder)
    setForm((f) => ({
      ...f,
      backend: { folder, branch: '', tag: null, service: s?.backendService ?? '' },
      lb: { folder: s?.lbFolder ?? '', branch: '', tag: null, service: s?.lbService ?? '' },
    }))
    setSynced(true)
  }
  const serviceOptions: Option[] = (services ?? []).map((s) => ({
    value: s.name,
    detail: <span className="flex items-center gap-2 text-xs text-muted"><Dot tone={s.state === 'active' ? 'ok' : 'bad'} />{s.state}</span>,
  }))
  const servicePicker = (value: string, onChange: (v: string) => void) => (
    <Combobox label="Service to restart" placeholder="Choose a service" custom value={value} options={serviceOptions} loading={!services && !servicesError} onChange={(v) => onChange(withServiceSuffix(v))} />
  )
  return (
    <>
      {servicesError && <Notice tone="bad">{servicesError}</Notice>}
      {scope !== 'frontend' && (
        <Panel className="space-y-4 p-5">
          <h2 className="display text-lg">Backend</h2>
          <FolderPicker kind="backend" value={form.backend.folder} onChange={pickBackend} />
          <RefPickers kind="backend" target={form.backend} onChange={part('backend')} />
          {servicePicker(form.backend.service, (service) => part('backend')({ service }))}
          {pair?.lbFolder && (
            <div className="space-y-4 border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">Load-balance copy</h3><Mono className="text-soft">{pair.lbFolder}</Mono>
              </div>
              <Switch label="Same branch and tag as the backend" checked={synced} onChange={(v) => {
                if (!v) part('lb')({ branch: form.backend.branch, tag: form.backend.tag })
                setSynced(v)
              }} />
              {!synced && <RefPickers kind="backend" target={{ ...form.lb, folder: pair.lbFolder }} onChange={part('lb')} />}
              {servicePicker(form.lb.service, (service) => part('lb')({ service }))}
            </div>
          )}
        </Panel>
      )}
      {scope !== 'backend' && (
        <Panel className="space-y-4 p-5">
          <h2 className="display text-lg">Frontend</h2>
          <FolderPicker kind="frontend" value={form.frontend.folder} onChange={(folder) => part('frontend')({ folder, branch: '', tag: null })} />
          <RefPickers kind="frontend" target={form.frontend} onChange={part('frontend')} />
          {needsIndexFix(sites, form.frontend.folder) && <Notice tone="warn">This folder keeps its own base href. It is saved before the update and written back afterwards.</Notice>}
        </Panel>
      )}
    </>
  )
}

function FolderPicker({ kind, value, onChange }: { kind: RepoKind; value: string; onChange: (v: string) => void }) {
  const { data, error } = useApi<string[]>(`/folders/${kind}`)
  return (
    <>
      <Combobox label="Folder" placeholder="Choose a folder" value={value} options={(data ?? []).map((f) => ({ value: f }))} loading={!data && !error} onChange={onChange} />
      {error && <Notice tone="bad">{error}</Notice>}
    </>
  )
}

function RefPickers({ kind, target, onChange }: { kind: RepoKind; target: { folder: string; branch: string; tag: string | null }; onChange: (v: { branch?: string; tag?: string | null }) => void }) {
  const { folder, branch, tag } = target
  const { data, error, loading, reload } = useApi<Refs>(folder ? `/refs/${kind}/${folder}?refresh=1` : null)
  const mine = (t: string) => !!branch && t.startsWith(branch)
  const tags: Option[] = [
    ...(data?.tags ?? []).filter(mine).map((value) => ({ value, group: 'For this branch' })),
    ...(data?.tags ?? []).filter((t) => !mine(t)).map((value) => ({ value, group: branch ? 'Other tags' : undefined })),
  ]
  return (
    <>
      <div className="grid gap-4 sm:max-xl:grid-cols-2">
        <Combobox
          label="Branch" placeholder="Choose a branch" custom disabled={!folder} loading={loading} value={branch}
          options={(data?.branches ?? []).map((value) => ({ value, detail: value === data?.info.branch && <Pill tone="muted">Current</Pill> }))}
          onChange={(b) => onChange({ branch: b, tag: null })}
          action={folder && <IconButton label="Refresh branches and tags" className="size-6" disabled={loading} onClick={reload}><RefreshCw size={14} strokeWidth={1.5} className={cx(loading && 'animate-spin')} /></IconButton>}
        />
        <Combobox
          label="Tag (optional)" placeholder="None, latest commit" custom disabled={!branch} loading={loading} value={tag ?? ''} options={tags}
          onChange={(t) => onChange({ tag: t })}
          action={tag && <button type="button" onClick={() => onChange({ tag: null })} className="text-xs text-soft hover:text-ink">Clear</button>}
        />
      </div>
      {data && <p className="text-xs text-muted">Now on <Mono className="text-xs text-soft">{refName(data.info)}</Mono>, commit <Mono className="text-xs text-soft">{sha(data.info)}</Mono> from {ago(data.info.time)}</p>}
      {(error || data?.fetchError) && <Notice tone={error ? 'bad' : 'warn'}>{error ?? `Could not refresh from origin, so this list may be old. ${data!.fetchError}`}</Notice>}
    </>
  )
}
