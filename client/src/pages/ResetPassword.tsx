import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api.ts'
import { Mark } from '../components/Mark.tsx'
import { Button, Field, Notice } from '../components/ui.tsx'

export function SignedOutPage({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="w-full max-w-80">
        <Mark size={40} />
        <h1 className="display mt-6 text-[32px]">{title}</h1>
        <p className="mt-2 mb-8 text-base text-soft">{text}</p>
        {children}
      </div>
    </main>
  )
}

export function ForgotPassword({ start, onBack }: { start: string; onBack: () => void }) {
  const [name, setName] = useState(start)
  const [sent, setSent] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      setSent((await api<{ minutes: number }>('/forgot', 'POST', { name })).minutes)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  if (sent) return (
    <SignedOutPage title="Check your email" text={<>If <span className="text-ink">{name.trim()}</span> has an account with an email address, a link is on its way. It works once, for {sent} minutes.</>}>
      <p className="mb-6 text-[13px] text-soft">Nothing after a few minutes? Look in the spam folder, or ask DevOps to reset it for you.</p>
      <Button large className="w-full" onClick={onBack}>Back to sign in</Button>
    </SignedOutPage>
  )
  return (
    <SignedOutPage title="Reset password" text="We will email you a link to choose a new one.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Username or email" autoComplete="username" autoCapitalize="none" autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" kind="primary" large className="w-full" disabled={busy}>{busy ? 'Sending' : 'Email me a link'}</Button>
        <Button kind="quiet" className="w-full" onClick={onBack}>Back to sign in</Button>
      </form>
    </SignedOutPage>
  )
}

/** Opened from the link in the email. */
export function ResetPassword({ onDone }: { onDone: () => void }) {
  const [token] = useState(() => location.hash.slice(1))
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [user, setUser] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Keeps the link out of the browser history.
  useEffect(() => history.replaceState(null, '', '/reset'), [])
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (next.length < 10) return setError('Use at least 10 characters.')
    if (next !== repeat) return setError('The new passwords do not match.')
    setBusy(true)
    setError('')
    try {
      setUser((await api<{ user: string }>('/reset', 'POST', { token, next })).user)
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  if (user) return (
    <SignedOutPage title="Password changed" text={<>Sign in as <span className="text-ink">{user}</span> with your new password. You were signed out everywhere else.</>}>
      <Button kind="primary" large className="w-full" onClick={onDone}>Sign in</Button>
    </SignedOutPage>
  )
  return (
    <SignedOutPage title="New password" text="Choose a password only you know.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="New password" hint="At least 10 characters" type="password" autoComplete="new-password" autoFocus required value={next} onChange={(e) => setNext(e.target.value)} />
        <Field label="Repeat new password" type="password" autoComplete="new-password" required value={repeat} onChange={(e) => setRepeat(e.target.value)} />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" kind="primary" large className="w-full" disabled={busy}>{busy ? 'Saving' : 'Save password'}</Button>
        <Button kind="quiet" className="w-full" onClick={onDone}>Go to sign in</Button>
      </form>
    </SignedOutPage>
  )
}
