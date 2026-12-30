import type { Environment } from '../../../shared/types.ts'
import { liveVersion } from '../format.ts'
import { siteHealth } from './parts.ts'
import { cx, Dot } from './ui.tsx'

/** One site at a glance: its name, its health, and the versions that are live. */
export function SiteTile({ e, selected, onClick }: { e: Environment; selected?: boolean; onClick: () => void }) {
  const h = siteHealth(e)
  const [name, ...rest] = e.site.domain.split('.')
  return (
    <button
      type="button" aria-pressed={selected} onClick={onClick}
      className={cx('min-w-0 rounded-2xl p-5 text-left ring-1 ring-inset transition-[background-color,box-shadow,transform] active:scale-[0.99]', selected ? 'bg-raised ring-muted' : 'bg-panel ring-line hover:bg-raised')}
    >
      <span className="flex items-center justify-between gap-3 text-[13px]">
        <span className="truncate text-soft">{e.site.match || 'default'}</span>
        <span className={cx('flex items-center gap-2 whitespace-nowrap', h.tone === 'bad' ? 'text-bad' : h.tone === 'warn' ? 'text-warn' : 'text-soft')}><Dot tone={h.tone} />{h.text}</span>
      </span>
      <span className="display mt-3 block truncate text-xl">{name}</span>
      <span className="block truncate text-[13px] text-muted">{rest.join('.')}</span>
      <span className="mt-4 grid grid-cols-2 gap-3 text-[13px]">
        {([['Frontend', e.frontend], ['Backend', e.backend]] as const).map(([label, r]) => (
          <span key={label} className="min-w-0"><span className="block text-xs text-muted">{label}</span><span className="block truncate font-medium tabular-nums">{r ? liveVersion(r) : 'Missing'}</span></span>
        ))}
      </span>
    </button>
  )
}
