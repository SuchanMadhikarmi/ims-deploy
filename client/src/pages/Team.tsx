import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'wouter'
import { ROLE_NAME, type Activity, type Person, type Role } from '../../../shared/types.ts'
import { api, useApi } from '../api.ts'
import { useAppState } from '../app-state.ts'
import { copyText } from '../components/LogView.tsx'
import { Button, Field, IconButton, Modal, Notice, PageTitle, Panel, Segmented } from '../components/ui.tsx'
import { ago, dayName, timeOfDay } from '../format.ts'

const ROLES = [['qa', 'QA'], ['admin', 'DevOps']] as const
const CAN: Record<Role, string> = {
  admin: 'Can do everything: deploy, restart services, edit sites and manage people.',
  qa: 'Can deploy, and see environments, logs and history.',
}

export function TeamPage() {
  const [tab, setTab] = useState<'people' | 'activity'>('people')
  const [adding, setAdding] = useState(false)
  return (
    <>
      <PageTitle title="Team">
        <Segmented label="View" value={tab} options={[['people', 'People'], ['activity', 'Activity']]} onChange={setTab} />
        <Button kind="primary" onClick={() => (setTab('people'), setAdding(true))}><Plus size={16} strokeWidth={1.5} />Add person</Button>
      </PageTitle>
      {tab === 'people' ? <People adding={adding} onAdded={() => setAdding(false)} /> : <ActivityList />}
    </>
  )
}

type Ask = { action: 'reset' | 'remove' | 'move'; person: Person }

function People({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const { state } = useAppState()
  const { data, error, reload } = useApi<Person[]>('/users')
  const [ask, setAsk] = useState<Ask | null>(null)
  const [secret, setSecret] = useState<{ name: string; password: string } | null>(null)
  const [failed, setFailed] = useState('')
  const [busy, setBusy] = useState(false)

  const confirm = async ({ action, person: { name, role } }: Ask) => {
    setBusy(true)
    setFailed('')
    try {
      if (action === 'remove') await api(`/users/${name}`, 'DELETE')
      if (action === 'move') await api(`/users/${name}`, 'PUT', { role: role === 'qa' ? 'admin' : 'qa' })
      if (action === 'reset') setSecret({ name, password: (await api<{ password: string }>(`/users/${name}/reset`, 'POST')).password })
      setAsk(null)
    } catch (e) {
      setFailed((e as Error).message)
    }
    setBusy(false)
    void reload()
  }
  const words = ask && {
    reset: { title: `Reset the password of ${ask.person.name}?`, text: 'They are signed out everywhere and get a new temporary password.', button: 'Reset password' },
    remove: { title: `Remove ${ask.person.name}?`, text: 'They are signed out and can no longer sign in. Their deployments and activity stay in the records.', button: 'Remove' },
    move: { title: `Move ${ask.person.name} to ${ROLE_NAME[ask.person.role === 'qa' ? 'admin' : 'qa']}?`, text: CAN[ask.person.role === 'qa' ? 'admin' : 'qa'], button: 'Move' },
  }[ask.action]

  return (
    <>
      {error && <Notice tone="bad">{error}</Notice>}
      {(['admin', 'qa'] as const).map((role) => {
        const people = data?.filter((p) => p.role === role) ?? []
        return (
          <section key={role} className="mb-10">
            <h2 className="display text-[22px]">{ROLE_NAME[role]}</h2>
            <p className="mt-1 mb-4 text-soft">{CAN[role]}</p>
            <Panel className="overflow-hidden">
              {people.map((p) => (
                <div key={p.name} data-person={p.name} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 px-5 py-3.5 not-first:border-t md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_210px]">
                  <p className="truncate font-medium">{p.name}{p.name === state.user && <span className="font-normal text-muted"> (you)</span>}</p>
                  <p className="text-[13px] max-md:order-last max-md:col-span-2">
                    {p.mustChange ? <span className="text-warn">Has not chosen a password yet</span> : <span className="text-soft">{p.lastSignIn ? `Signed in ${ago(p.lastSignIn)}` : 'No sign-in recorded'}</span>}
                  </p>
                  <p className="text-[13px] max-md:order-last max-md:col-span-2">
                    {p.deployments ? <Link href={`/history?q=${encodeURIComponent(p.name)}`} className="text-soft underline-offset-4 hover:text-ink hover:underline">{p.deployments} deployment{p.deployments === 1 ? '' : 's'}</Link> : <span className="text-muted">No deployments</span>}
                  </p>
                  <div className="flex h-8 items-center justify-end gap-1">
                    {p.name !== state.user && (
                      <>
                        <Button small kind="quiet" onClick={() => (setFailed(''), setAsk({ action: 'move', person: p }))}>Move to {ROLE_NAME[role === 'qa' ? 'admin' : 'qa']}</Button>
                        <IconButton label={`Reset password of ${p.name}`} onClick={() => (setFailed(''), setAsk({ action: 'reset', person: p }))}><KeyRound size={16} strokeWidth={1.5} /></IconButton>
                        <IconButton label={`Remove ${p.name}`} onClick={() => (setFailed(''), setAsk({ action: 'remove', person: p }))}><Trash2 size={16} strokeWidth={1.5} /></IconButton>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {!people.length && <p className="px-5 py-6 text-soft">{data ? `Nobody in ${ROLE_NAME[role]} yet.` : 'Loading'}</p>}
            </Panel>
          </section>
        )
      })}
      {adding && <AddPerson onClose={onAdded} onAdded={(s) => (onAdded(), setSecret(s), void reload())} />}
      <Modal
        open={!!ask} onClose={() => !busy && setAsk(null)} title={words?.title} description={words?.text}
        footer={<><Button onClick={() => setAsk(null)} disabled={busy}>Cancel</Button><Button kind={ask?.action === 'remove' ? 'danger' : 'primary'} disabled={busy} onClick={() => ask && confirm(ask)}>{words?.button}</Button></>}
      >
        {failed && <Notice tone="bad">{failed}</Notice>}
      </Modal>
      {secret && <TemporaryPassword {...secret} onClose={() => setSecret(null)} />}
    </>
  )
}

function AddPerson({ onClose, onAdded }: { onClose: () => void; onAdded: (s: { name: string; password: string }) => void }) {
  const [name, setName] = useState('')
  const [role, setRole] = useState<Role>('qa')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { password } = await api<{ password: string }>('/users', 'POST', { name, role })
      onAdded({ name: name.trim().toLowerCase(), password })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      open onClose={onClose} title="Add person" description="Give everyone their own account, so the records show who did what."
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" form="add-person" disabled={busy}>Add person</Button></>}
    >
      <form id="add-person" onSubmit={submit} className="space-y-5 pt-1">
        <Field label="Username" hint="Lowercase letters, numbers, dots or dashes" placeholder="firstname.lastname" autoFocus autoComplete="off" autoCapitalize="none" required value={name} onChange={(e) => (setName(e.target.value), setError(''))} />
        <div>
          <p className="mb-1.5 text-[13px] text-soft">Team</p>
          <Segmented label="Team" value={role} options={ROLES} onChange={setRole} />
          <p className="mt-2.5 text-[13px] text-soft">{CAN[role]}</p>
        </div>
        {error && <Notice tone="bad">{error}</Notice>}
      </form>
    </Modal>
  )
}

function TemporaryPassword({ name, password, onClose }: { name: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const text = `IMS Deploy: ${location.origin}\nUsername: ${name}\nTemporary password: ${password}`
  return (
    <Modal
      open onClose={onClose} title={`Send this to ${name}`} description="It is shown only once. They choose their own password when they first sign in."
      footer={<>
        <Button onClick={async () => setCopied(await copyText(text))}>{copied ? <Check size={16} strokeWidth={1.5} /> : <Copy size={16} strokeWidth={1.5} />}{copied ? 'Copied' : 'Copy message'}</Button>
        <Button kind="primary" onClick={onClose}>Done</Button>
      </>}
    >
      <dl className="grid grid-cols-[88px_1fr] items-baseline gap-y-2 rounded-xl bg-well p-5">
        <dt className="text-[13px] text-muted">Username</dt><dd className="font-mono">{name}</dd>
        <dt className="text-[13px] text-muted">Password</dt><dd data-secret className="font-mono text-lg">{password}</dd>
      </dl>
    </Modal>
  )
}

const KINDS = [['all', 'All'], ['deploy', 'Deployments'], ['service', 'Restarts'], ['site', 'Sites'], ['team', 'Team'], ['signin', 'Sign-ins']] as const

function ActivityList() {
  const { data, error } = useApi<Activity[]>('/activity', 15_000)
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>('all')
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(100)
  const rows = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    return (data ?? []).filter((a) => (kind === 'all' || a.kind === kind) && words.every((w) => `${a.user} ${a.text} ${a.ip}`.toLowerCase().includes(w)))
  }, [data, kind, search])
  const days = useMemo(() => [...Map.groupBy(rows.slice(0, limit), (a) => dayName(a.t))], [rows, limit])
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <div className="max-w-full overflow-x-auto"><div className="w-max"><Segmented label="Kind of activity" value={kind} options={KINDS} onChange={setKind} /></div></div>
        <input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search activity" placeholder="Search person or action" className="h-9 w-64 rounded-lg bg-raised px-3.5 text-[13px]" />
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      {days.map(([day, list]) => (
        <section key={day} className="mb-8">
          <h2 className="mb-3 text-[15px]">{day}</h2>
          <Panel>
            <ul>
              {list.map((a, i) => (
                <li key={`${a.t}-${i}`} className="grid grid-cols-[1fr_auto] items-baseline gap-x-6 px-5 py-3 not-first:border-t">
                  <p className="min-w-0 break-words"><span className="font-medium">{a.user}</span> <span className={a.text.startsWith('failed') ? 'text-bad' : 'text-soft'}>{a.text}</span></p>
                  <p className="text-right text-[13px] tabular-nums">{timeOfDay(a.t)}<span className="ml-4 inline-block min-w-28 font-mono text-xs text-muted max-md:hidden" title="Address it came from">{a.ip}</span></p>
                </li>
              ))}
            </ul>
          </Panel>
        </section>
      ))}
      {!rows.length && !error && <p className="py-16 text-center text-soft">{!data ? 'Loading' : data.length ? 'Nothing matches.' : 'Nothing has happened yet.'}</p>}
      {rows.length > limit && <div className="text-center"><Button onClick={() => setLimit(limit + 100)}>Show 100 more</Button></div>}
    </>
  )
}
