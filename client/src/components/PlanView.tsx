import type { Plan, RepoTarget } from '../../../shared/types.ts'
import { cx, Mono, Pill } from './ui.tsx'

/** What a deployment will touch. The load-balance copy hangs off the backend it follows. */
export function PlanView({ plan }: { plan: Plan }) {
  const synced = plan.lb && plan.backend && plan.lb.branch === plan.backend.branch && plan.lb.tag === plan.backend.tag
  return (
    <div>
      {plan.backend && <Target name="Backend" target={plan.backend} service={plan.backend.service} />}
      {plan.lb && (
        <div className="relative pl-7">
          <span aria-hidden className="absolute top-[-14px] left-2 h-[46px] w-3.5 rounded-bl-md border-b border-l border-line-strong" />
          <Target name="Load-balance copy" target={plan.lb} service={plan.lb.service} badge={<Pill tone="warn">{synced ? 'Same version' : 'Different version'}</Pill>} />
        </div>
      )}
      {plan.frontend && (
        <Target name="Frontend" target={plan.frontend} divided={!!plan.backend} badge={plan.frontend.fixIndex && <Pill tone="warn">Keeps base href</Pill>} />
      )}
      <div className="border-t pt-4">
        <p className="mb-2 text-[13px] text-soft">Then restarts</p>
        <ul className="flex flex-wrap gap-1.5">
          {plan.services.map((s) => <li key={s} className="rounded border px-2 py-0.5"><Mono className="text-xs">{s}</Mono></li>)}
        </ul>
      </div>
    </div>
  )
}

function Target({ name, target, service, badge, divided }: { name: string; target: RepoTarget; service?: string; badge?: React.ReactNode; divided?: boolean }) {
  return (
    <div className={cx('pb-5', divided && 'border-t pt-5')}>
      <div className="mb-2 flex min-h-[22px] flex-wrap items-center gap-x-2.5 gap-y-1">
        <h3 className="text-[13px] font-medium">{name}</h3>
        {badge}
      </div>
      <dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
        <dt className="text-muted">Folder</dt>
        <dd><Mono>{target.folder}</Mono></dd>
        <dt className="text-muted">Branch</dt>
        <dd><Mono>{target.branch}</Mono></dd>
        <dt className="text-muted">Tag</dt>
        <dd>{target.tag ? <Mono>{target.tag}</Mono> : <span className="text-soft">None, uses the latest commit</span>}</dd>
        {service && (
          <>
            <dt className="text-muted">Service</dt>
            <dd><Mono>{service}</Mono></dd>
          </>
        )}
      </dl>
    </div>
  )
}
