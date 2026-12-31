import { Check, Copy, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LogLine, StepKey } from '../../../shared/types.ts'
import { clock } from '../format.ts'
import { Button, cx } from './ui.tsx'

const COLOR = { info: 'text-soft', cmd: 'text-ink font-medium', out: 'text-soft', ok: 'text-ok', warn: 'text-warn', error: 'text-bad' }

export function LogView({ log, step, stepTitle, onClearStep, className }: {
  log: LogLine[]
  step?: StepKey | null
  stepTitle?: string
  onClearStep?: () => void
  className?: string
}) {
  const [search, setSearch] = useState('')
  const [copied, setCopied] = useState(false)
  const [follow, setFollow] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => {
    const q = search.toLowerCase()
    return log.filter((l) => (!step || l.step === step) && (!q || l.text.toLowerCase().includes(q)))
  }, [log, step, search])

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [shown, follow])

  const copy = async () => {
    const text = log.map((l) => `${clock(l.t)}  ${l.level === 'cmd' ? '$ ' : ''}${l.text}`).join('\n')
    if (await copyText(text)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }
  return (
    <div className={cx('flex min-h-0 flex-col overflow-hidden rounded-2xl bg-well ring-1 ring-line ring-inset', className)}>
      <div className="flex flex-wrap items-center gap-2 border-b bg-panel px-3 py-2">
        <label className="flex min-w-40 flex-1 items-center gap-2 text-muted">
          <Search size={15} strokeWidth={1.5} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search the log" className="h-7 w-full bg-transparent text-[13px] text-ink outline-none" />
        </label>
        {step && <Button small kind="quiet" onClick={onClearStep}>{stepTitle} only. Show all</Button>}
        <Button small onClick={copy}>
          {copied ? <Check size={15} strokeWidth={1.5} /> : <Copy size={15} strokeWidth={1.5} />}
          {copied ? 'Copied' : 'Copy full log'}
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={box} tabIndex={0} role="log" aria-label="Deployment log" aria-live="off"
          onScroll={(e) => {
            const el = e.currentTarget
            setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
          }}
          className="h-full overflow-y-auto px-4 py-3 font-mono text-xs leading-5"
        >
          {shown.map((l) => (
            <div key={l.n} className="grid grid-cols-[64px_1fr] gap-2">
              <span className="text-muted tabular-nums select-none">{clock(l.t)}</span>
              <span className={cx('break-words whitespace-pre-wrap', COLOR[l.level])}>{l.level === 'cmd' && <span className="text-muted select-none">$ </span>}{l.text}</span>
            </div>
          ))}
          {!shown.length && <p className="text-muted">{search ? 'No lines match this search.' : 'No output yet.'}</p>}
        </div>
        {!follow && <Button small className="absolute right-4 bottom-3" onClick={() => setFollow(true)}>Go to latest</Button>}
      </div>
    </div>
  )
}

/** navigator.clipboard only exists on https; internal http addresses need the older way. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.cssText = 'position:fixed;opacity:0'
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  }
}
