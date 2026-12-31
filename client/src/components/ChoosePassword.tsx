import { useState } from 'react'
import { api } from '../api.ts'
import { Button, Field, Notice } from './ui.tsx'

/** Used at the first sign-in and from the account button. */
export function ChoosePassword({ user, currentLabel, onDone }: { user: string; currentLabel: string; onDone: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (next.length < 10) return setError('Use at least 10 characters.')
    if (next !== repeat) return setError('The new passwords do not match.')
    setBusy(true)
    setError('')
    try {
      await api('/password', 'POST', { current, next })
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <input type="text" name="username" autoComplete="username" value={user} readOnly hidden />
      <Field label={currentLabel} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      <Field label="New password" hint="At least 10 characters" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />
      <Field label="Repeat new password" type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
      {error && <Notice tone="bad">{error}</Notice>}
      <Button type="submit" kind="primary" large className="w-full" disabled={busy}>{busy ? 'Saving' : 'Save password'}</Button>
    </form>
  )
}
