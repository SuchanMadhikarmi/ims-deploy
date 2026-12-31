import { useState } from 'react'
import { api } from '../api.ts'
import { Button, Field, Notice } from '../components/ui.tsx'
import { Mark } from '../components/Mark.tsx'
import { ForgotPassword } from './ResetPassword.tsx'

export function Login({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api('/login', 'POST', { username, password })
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  if (forgot) return <ForgotPassword start={username} onBack={() => (setForgot(false), setError(''), setPassword(''))} />
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-80 space-y-4">
        <div className="mb-10"><Mark size={40} /><h1 className="display mt-6 text-[32px]">IMS Deploy</h1><p className="mt-2 text-base text-soft">Sign in to release to your servers.</p></div>
        <Field label="Username" autoComplete="username" autoCapitalize="none" autoFocus required value={username} onChange={(e) => setUsername(e.target.value)} />
        <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" kind="primary" large className="w-full" disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</Button>
        <Button kind="quiet" className="w-full" onClick={() => setForgot(true)}>Forgot password?</Button>
        <p className="text-center text-xs text-muted">No account? Ask DevOps to add you.</p>
      </form>
    </main>
  )
}
