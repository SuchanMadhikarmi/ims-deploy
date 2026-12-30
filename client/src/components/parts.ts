import type { Environment, Plan, RepoInfo, ServiceInfo } from '../../../shared/types.ts'
import type { Part } from './Schematic.tsx'

/** What is live in a folder right now, from the environments list. */
export function liveIn(envs: Environment[] | undefined, folder: string): RepoInfo | null {
  for (const e of envs ?? []) {
    if (e.site.backendFolder === folder) return e.backend
    if (e.site.lbFolder === folder) return e.lb
    if (e.site.frontendFolder === folder) return e.frontend
  }
  return null
}

export function planParts(plan: Plan, now: (key: Part['key'], folder: string) => RepoInfo | null): Part[] {
  const parts: Part[] = []
  if (plan.frontend) parts.push({
    key: 'frontend', title: 'Frontend', folder: plan.frontend.folder, next: plan.frontend, now: now('frontend', plan.frontend.folder),
    remark: plan.frontend.fixIndex ? { tone: 'warn', text: 'Keeps its base href' } : undefined,
  })
  if (plan.backend) parts.push({
    key: 'backend', title: 'Backend', folder: plan.backend.folder, next: plan.backend, now: now('backend', plan.backend.folder),
    service: { name: plan.backend.service, tone: 'muted', text: 'will restart' },
  })
  if (plan.lb) {
    const same = plan.lb.branch === plan.backend?.branch && plan.lb.tag === plan.backend.tag
    parts.push({
      key: 'lb', title: 'Load-balance copy', folder: plan.lb.folder, next: plan.lb, now: now('lb', plan.lb.folder),
      service: { name: plan.lb.service, tone: 'muted', text: 'will restart' },
      remark: same ? undefined : { tone: 'warn', text: 'Different version from the backend' },
    })
  }
  return parts
}

/** systemd often says the same thing twice, as in "failed (failed)". */
export const stateText = (s: ServiceInfo) => (s.state === s.sub ? s.state : `${s.state} (${s.sub})`)

export const serviceLine = (s: ServiceInfo): Part['service'] => ({
  name: s.name, tone: s.state === 'active' ? 'ok' : 'bad', text: s.exists ? (s.state === 'active' ? s.sub : stateText(s)) : 'does not exist',
})

export type SiteHealth = { tone: 'ok' | 'warn' | 'bad'; text: string }
export function siteHealth(e: Environment): SiteHealth {
  const services = [e.backendService, e.lbService].filter((s) => s !== null)
  const down = services.filter((s) => s.state !== 'active')
  if (down.length) return { tone: 'bad', text: down.length === 1 ? '1 service down' : `${down.length} services down` }
  if (!e.backend || !e.frontend || (e.site.lbFolder && !e.lb)) return { tone: 'bad', text: 'Folder missing' }
  if (e.lb && e.lb.sha !== e.backend.sha) return { tone: 'warn', text: 'Copies differ' }
  return { tone: 'ok', text: 'Running' }
}
