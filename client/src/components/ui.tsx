import * as Dialog from '@radix-ui/react-dialog'
import * as Popover from '@radix-ui/react-popover'
import { Command } from 'cmdk'
import { Check, ChevronsUpDown, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import type { Tone } from '../format.ts'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

const BUTTON = {
  primary: 'bg-cta text-cta-ink hover:bg-cta-hover font-medium',
  secondary: 'bg-raised hover:bg-thumb',
  quiet: 'text-soft hover:bg-raised hover:text-ink',
  danger: 'border border-bad/40 text-bad hover:bg-bad/10',
}
export function Button({ kind = 'secondary', small, large, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof BUTTON; small?: boolean; large?: boolean }) {
  return (
    <button
      type="button"
      {...p}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap transition-[background-color,color,transform] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100',
        large ? 'h-12 rounded-xl px-6 text-[15px]' : small ? 'h-7 rounded-md px-2.5 text-[13px]' : 'h-9 rounded-lg px-4',
        BUTTON[kind], className,
      )}
    />
  )
}

export function IconButton({ label, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button" aria-label={label} title={label} {...p}
      className={cx('inline-flex size-8 shrink-0 items-center justify-center rounded-md text-soft transition-colors hover:bg-raised hover:text-ink disabled:opacity-45', className)}
    />
  )
}

/** The thumb slides between options, so the change is visible and not just a new highlight. */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)
  const names = options.map((o) => o.join()).join()
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current?.querySelector<HTMLElement>('[aria-pressed=true]')
      if (el) setThumb({ left: el.offsetLeft, width: el.offsetWidth })
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(box.current!)
    return () => watch.disconnect()
  }, [value, names])
  return (
    <div ref={box} role="group" aria-label={label} className="relative inline-flex max-w-full rounded-[10px] bg-raised p-[3px]">
      {thumb && <span aria-hidden className="absolute inset-y-[3px] rounded-[7px] bg-thumb transition-[left,width] duration-[260ms]" style={thumb} />}
      {options.map(([v, text]) => (
        <button
          key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}
          className={cx('relative h-[30px] truncate rounded-[7px] px-3.5 text-[13px] transition-colors', v === value ? 'font-medium text-ink' : 'text-soft hover:text-ink')}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

const DOT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', run: 'bg-run', muted: 'bg-muted' }
export const Dot = ({ tone, live }: { tone: Tone; live?: boolean }) => (
  <span aria-hidden className={cx('inline-block size-1.5 shrink-0 rounded-full', DOT[tone], live && 'animate-[pulse-dot_1.4s_ease-in-out_infinite]')} />
)

const PILL: Record<Tone, string> = {
  ok: 'bg-ok/10 text-ok', warn: 'bg-warn/10 text-warn', bad: 'bg-bad/10 text-bad', run: 'bg-run/10 text-run', muted: 'bg-raised text-soft',
}
export const Pill = ({ tone, dot, live, children }: { tone: Tone; dot?: boolean; live?: boolean; children: ReactNode }) => (
  <span className={cx('inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded px-2 text-xs whitespace-nowrap', PILL[tone])}>
    {dot && <Dot tone={tone} live={live} />}
    {children}
  </span>
)

export const Mono = ({ children, className, title }: { children: ReactNode; className?: string; title?: string }) => (
  <span title={title} className={cx('font-mono text-[13px] break-all', className)}>{children}</span>
)

export const Notice = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <div role={tone === 'bad' ? 'alert' : 'status'} className={cx('rounded-md px-3 py-2 text-[13px]', PILL[tone])}>{children}</div>
)

export const Panel = ({ children, className }: { children: ReactNode; className?: string }) => (
  <section className={cx('rounded-2xl bg-panel ring-1 ring-line ring-inset', className)}>{children}</section>
)

export const PageTitle = ({ title, children }: { title: ReactNode; children?: ReactNode }) => (
  <div className="mb-8 flex min-h-10 flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <h1 className="display text-[32px]">{title}</h1>
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </div>
)

const INPUT = 'h-10 w-full rounded-lg border border-line-strong bg-canvas px-3 transition-colors hover:border-muted disabled:opacity-50'
export function Field({ label, hint, error, mono, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string; mono?: boolean }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] text-soft">{label}</label>
      <input
        id={id} spellCheck={false} aria-invalid={!!error} aria-describedby={hint || error ? `${id}-note` : undefined} {...p}
        className={cx(INPUT, mono && 'font-mono text-[13px]', error && 'border-bad!')}
      />
      {(error || hint) && <p id={`${id}-note`} className={cx('mt-1.5 text-xs', error ? 'text-bad' : 'text-muted')}>{error ?? hint}</p>}
    </div>
  )
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="group inline-flex items-center gap-2.5 text-left text-[13px]">
      <span className={cx('flex h-[18px] w-8 shrink-0 items-center rounded-full p-0.5 transition-colors', checked ? 'bg-cta' : 'bg-line-strong')}>
        <span className={cx('size-3.5 rounded-full transition-transform', checked ? 'translate-x-[14px] bg-cta-ink' : 'bg-ink')} />
      </span>
      {label}
    </button>
  )
}

export interface Option {
  value: string
  group?: string
  detail?: ReactNode
}
/** Plain text search. The default fuzzy search would offer v0.12.0 when someone types v0.2.0. */
const match = (value: string, search: string) => {
  const [v, s] = [value.toLowerCase(), search.trim().toLowerCase()]
  return v === s ? 1 : v.startsWith(s) ? 0.8 : v.includes(s) ? 0.6 : 0
}

/** Searchable list. With `custom`, anything typed can be used even if it is not listed. */
export function Combobox({ label, value, options, onChange, placeholder, loading, custom, disabled, action }: {
  label: string
  value: string
  options: Option[]
  onChange: (v: string) => void
  placeholder: string
  loading?: boolean
  custom?: boolean
  disabled?: boolean
  action?: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }
  const groups = [...new Set(options.map((o) => o.group ?? ''))]
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex h-5 items-center justify-between">
        <span id={id} className="text-[13px] text-soft">{label}</span>
        {action}
      </div>
      <Popover.Root open={open} onOpenChange={(o) => (setOpen(o), setSearch(''))}>
        <Popover.Trigger disabled={disabled} aria-labelledby={`${id} ${id}-value`} className={cx(INPUT, 'flex items-center justify-between gap-2 text-left')}>
          <span id={`${id}-value`} className={cx('truncate', value ? 'font-mono text-[13px]' : 'text-muted')}>{value || (loading ? 'Loading' : placeholder)}</span>
          <ChevronsUpDown size={15} strokeWidth={1.5} className="shrink-0 text-muted" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={4} className="z-50 w-(--radix-popover-trigger-width) min-w-72 overflow-hidden rounded-lg border border-line-strong bg-panel shadow-xl shadow-[#000]/30 animate-[appear_120ms]">
            <Command filter={match}>
              <Command.Input value={search} onValueChange={setSearch} placeholder={custom ? 'Search or type a name' : 'Search'} className="h-10 w-full border-b bg-transparent px-3 text-[13px] outline-none" />
              <Command.List className="max-h-72 overflow-y-auto p-1">
                <Command.Empty className="px-2 py-3 text-[13px] text-muted">{loading ? 'Loading' : 'Nothing found'}</Command.Empty>
                {groups.map((g) => (
                  <Command.Group key={g} heading={g || undefined} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted">
                    {options.filter((o) => (o.group ?? '') === g).map((o) => (
                      <Command.Item key={o.value} value={o.value} onSelect={() => pick(o.value)} className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1.5 data-[selected=true]:bg-raised">
                        <Check size={15} strokeWidth={1.5} className={cx('shrink-0', o.value !== value && 'invisible')} />
                        <Mono className="flex-1">{o.value}</Mono>
                        {o.detail}
                      </Command.Item>
                    ))}
                  </Command.Group>
                ))}
                {custom && search.trim() && !options.some((o) => o.value === search.trim()) && (
                  <Command.Item forceMount value={`${search.trim()} (typed)`} onSelect={() => pick(search.trim())} className="rounded-md px-2 py-1.5 text-[13px] data-[selected=true]:bg-raised">
                    Use <Mono>{search.trim()}</Mono>
                  </Command.Item>
                )}
              </Command.List>
            </Command>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}

/** A centred window, or a panel from the right with `side`. */
export function Modal({ open, onClose, title, description, side, wide, children, footer }: {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  side?: boolean
  wide?: boolean
  children?: ReactNode
  footer?: ReactNode
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => o || onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[#000]/60 animate-[appear_140ms]" />
        <Dialog.Content
          {...(!description && { 'aria-describedby': undefined })}
          className={cx(
            'fixed z-40 flex flex-col border-line-strong bg-panel outline-none',
            side
              ? 'inset-y-0 right-0 w-full max-w-3xl border-l animate-[slide-in_180ms_var(--ease-out)]'
              : cx('top-1/2 left-1/2 max-h-[90dvh] w-[calc(100vw-32px)] -translate-1/2 rounded-2xl border animate-[appear_140ms]', wide ? 'max-w-2xl' : 'max-w-md'),
          )}
        >
          <header className="flex items-start justify-between gap-4 px-6 pt-5 pb-4">
            <div className="min-w-0">
              <Dialog.Title className="display text-xl">{title}</Dialog.Title>
              {description && <Dialog.Description className="mt-1 text-[13px] text-soft">{description}</Dialog.Description>}
            </div>
            <Dialog.Close asChild><IconButton label="Close" className="-mt-1 -mr-2"><X size={16} strokeWidth={1.5} /></IconButton></Dialog.Close>
          </header>
          {children && <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">{children}</div>}
          {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-4">{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
