import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Site } from '../../../shared/types.ts'
import { checkSite, withServiceSuffix } from '../../../shared/plan.ts'
import { api, useApi } from '../api.ts'
import { Button, Field, IconButton, Modal, Mono, Notice, PageTitle, Panel, Pill, Switch } from '../components/ui.tsx'

type Draft = Omit<Site, 'id'> & { id: string | null }
const BLANK: Draft = { id: null, domain: '', match: '', backendFolder: '', backendService: '', frontendFolder: '', lbFolder: '', lbService: '', fixIndex: false }

export function SitesPage() {
  const { data: sites, error, reload } = useApi<Site[]>('/sites')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [remove, setRemove] = useState<Site | null>(null)
  const [removeError, setRemoveError] = useState('')
  const confirmRemove = async (s: Site) => {
    try {
      await api(`/sites/${s.id}`, 'DELETE')
      setRemove(null)
    } catch (e) {
      setRemoveError((e as Error).message)
    }
    void reload()
  }
  return (
    <>
      <PageTitle title="Sites"><Button kind="primary" onClick={() => setDraft(BLANK)}><Plus size={16} strokeWidth={1.5} />Add site</Button></PageTitle>
      <p className="-mt-3 mb-6 max-w-[70ch] text-soft">Smart paste, Manual and Environments all use this list. When a domain has several profiles, the keyword found in the branch name decides which one is used.</p>
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="space-y-3">
        {sites?.map((s) => (
          <Panel key={s.id} className="p-5">
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <h2><Mono className="text-sm">{s.domain}</Mono></h2>
              <Pill tone="muted">{s.match ? `Branch contains "${s.match}"` : 'Default'}</Pill>
              {s.fixIndex && <Pill tone="warn">Keeps base href</Pill>}
              <div className="ml-auto flex">
                <IconButton label="Edit site" onClick={() => setDraft(s)}><Pencil size={15} strokeWidth={1.5} /></IconButton>
                <IconButton label="Delete site" onClick={() => (setRemoveError(''), setRemove(s))}><Trash2 size={15} strokeWidth={1.5} /></IconButton>
              </div>
            </div>
            <dl className="grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-3">
              {([['Backend', s.backendFolder, s.backendService], ['Load-balance copy', s.lbFolder, s.lbService], ['Frontend', s.frontendFolder, '']] as const).map(([name, folder, service]) => (
                <div key={name}><dt className="mb-1 text-muted">{name}</dt><dd>{folder ? <Mono className="block">{folder}</Mono> : <span className="text-soft">None</span>}{service && <Mono className="block text-xs text-soft">{service}</Mono>}</dd></div>
              ))}
            </dl>
          </Panel>
        ))}
      </div>
      {draft && <SiteForm start={draft} others={(sites ?? []).filter((s) => s.id !== draft.id)} onClose={() => setDraft(null)} onSaved={() => (setDraft(null), void reload())} />}
      <Modal
        open={!!remove} onClose={() => setRemove(null)} title="Delete this site?"
        description={<>Messages for <Mono>{remove?.domain}</Mono>{remove?.match && ` (${remove.match})`} can no longer be deployed with Smart paste. Nothing on the server is deleted.</>}
        footer={<><Button onClick={() => setRemove(null)}>Cancel</Button><Button kind="danger" onClick={() => remove && confirmRemove(remove)}>Delete site</Button></>}
      >
        {removeError && <Notice tone="bad">{removeError}</Notice>}
      </Modal>
    </>
  )
}

function SiteForm({ start, others, onClose, onSaved }: { start: Draft; others: Site[]; onClose: () => void; onSaved: () => void }) {
  const [site, setSite] = useState(start)
  const [touched, setTouched] = useState<Partial<Record<keyof Site, boolean>>>({})
  const [tried, setTried] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const clean = {
    ...site, domain: site.domain.trim(), match: site.match.trim(), backendFolder: site.backendFolder.trim(), frontendFolder: site.frontendFolder.trim(), lbFolder: site.lbFolder.trim(),
    backendService: withServiceSuffix(site.backendService.trim()), lbService: withServiceSuffix(site.lbService.trim()),
  }
  const problems = checkSite(clean, others)
  const field = (key: Exclude<keyof Draft, 'id' | 'fixIndex'>, label: string, hint?: string, placeholder?: string) => (
    <Field
      mono label={label} hint={hint} placeholder={placeholder} value={site[key]} error={tried || touched[key] ? problems[key] : undefined}
      onChange={(e) => setSite({ ...site, [key]: e.target.value })} onBlur={() => setTouched({ ...touched, [key]: site[key] !== '' })}
    />
  )
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (Object.keys(problems).length) return
    setBusy(true)
    try {
      await (site.id ? api(`/sites/${site.id}`, 'PUT', clean) : api('/sites', 'POST', clean))
      onSaved()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      wide open onClose={onClose} title={site.id ? 'Edit site' : 'Add site'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="site-form" disabled={busy}>{busy ? 'Saving' : 'Save site'}</Button></>}
    >
      <form id="site-form" onSubmit={save} className="grid gap-4 pt-1 sm:grid-cols-2">
        {field('domain', 'Domain', undefined, 'qa.himshang.com.np')}
        {field('match', 'Branch keyword', 'Leave empty for the domain\'s default profile.', 'account')}
        {field('backendFolder', 'Backend folder')}
        {field('backendService', 'Backend service', undefined, 'WEBNAME.service')}
        {field('lbFolder', 'Load-balance folder', 'Leave both empty if there is none.')}
        {field('lbService', 'Load-balance service')}
        {field('frontendFolder', 'Frontend folder')}
        <div className="sm:col-span-2"><Switch label="Keep this server's base href in index.html when deploying the frontend" checked={site.fixIndex} onChange={(fixIndex) => setSite({ ...site, fixIndex })} /></div>
        {error && <div className="sm:col-span-2"><Notice tone="bad">{error}</Notice></div>}
      </form>
    </Modal>
  )
}
