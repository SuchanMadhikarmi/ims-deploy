import { useState } from 'react'
import type { EmailSettings } from '../../../shared/types.ts'
import { api, useApi } from '../api.ts'
import { Button, Field, Notice, Panel } from './ui.tsx'

export function EmailTab() {
  const { data, error, reload } = useApi<EmailSettings>('/email')
  if (!data) return error ? <Notice tone="bad">{error}</Notice> : <p className="text-soft">Loading</p>
  return <EmailForm start={data} onSaved={reload} />
}

function EmailForm({ start, onSaved }: { start: EmailSettings; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({ key: '', from: start.from, alerts: start.alerts.join(', '), appUrl: start.appUrl || location.origin })
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm({ ...form, [key]: e.target.value })
    setResult(null)
  }
  const save = async (test: boolean) => {
    setBusy(true)
    setResult(null)
    let saved = false
    try {
      await api('/email', 'PUT', { ...form, alerts: form.alerts.split(/[\s,;]+/) })
      saved = true
      setForm((f) => ({ ...f, key: '' }))
      const to = test ? (await api<{ to: string[] }>('/email/test', 'POST')).to : []
      setResult({ ok: true, text: test ? `Saved. A test email was sent to ${to.join(', ')}.` : 'Saved.' })
    } catch (e) {
      setResult({ ok: false, text: `${saved ? 'Saved, but the test email failed. ' : ''}${(e as Error).message}` })
    }
    await onSaved()
    setBusy(false)
  }
  return (
    <div className="max-w-2xl">
      <h2 className="display text-[22px]">Email</h2>
      <p className="mt-1 mb-4 text-soft">Sent through Zoho ZeptoMail when someone forgets their password, and when a deployment or a restart fails.</p>
      <Panel className="p-5">
        <form onSubmit={(e) => (e.preventDefault(), void save((e.nativeEvent as SubmitEvent).submitter?.dataset.test === '1'))} className="space-y-5">
          <Field label="Send failure emails to" hint="Your DevOps team. Separate several addresses with commas." placeholder="devops@company.com" required value={form.alerts} onChange={set('alerts')} />
          <Field label="Sender address" hint="Its domain must be verified in ZeptoMail." placeholder="deploy@company.com" type="email" required value={form.from} onChange={set('from')} />
          <Field
            mono label="Zoho API key" type="password" autoComplete="off" required={!start.hasKey} value={form.key} onChange={set('key')}
            placeholder={start.hasKey ? 'Saved. Leave empty to keep it.' : 'Zoho-enczapikey ...'} hint="Stored on this server only, and never shown again."
          />
          <Field mono label="Address of this app" hint="Links in emails open here." required value={form.appUrl} onChange={set('appUrl')} />
          {result && <Notice tone={result.ok ? 'ok' : 'bad'}>{result.text}</Notice>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" kind="primary" data-test="1" disabled={busy}>{busy ? 'Working' : 'Save and send a test'}</Button>
            <Button type="submit" disabled={busy}>Save</Button>
          </div>
        </form>
      </Panel>
    </div>
  )
}
