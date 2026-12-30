import type { RepoInfo, Status } from '../../shared/types.ts'

export const sha = (r: RepoInfo | null | undefined) => r?.sha.slice(0, 7) ?? ''
export const refName = (r: RepoInfo) => r.branch || r.tags[0] || 'detached commit'

export function duration(ms: number, tenths = false): string {
  const s = Math.max(0, ms) / 1000
  const m = Math.floor(s / 60)
  const rest = tenths ? (Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, '0') : String(Math.floor(s % 60)).padStart(2, '0')
  return `${String(m).padStart(2, '0')}:${rest}`
}

export function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86_400)
  return d < 60 ? `${d} day${d === 1 ? '' : 's'} ago` : new Date(t).toLocaleDateString()
}

export const dateTime = (t: number) =>
  new Date(t).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
export const clock = (t: number) => new Date(t).toLocaleTimeString('en-GB')
export const memory = (b: number) => `${Math.round(b / 1_048_576)} MB`

export const STATUS: Record<Status, { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'run' },
  paused: { label: 'Needs a decision', tone: 'warn' },
  success: { label: 'Succeeded', tone: 'ok' },
  partial: { label: 'Partly failed', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
  interrupted: { label: 'Interrupted', tone: 'bad' },
}
export type Tone = 'ok' | 'warn' | 'bad' | 'run' | 'muted'
