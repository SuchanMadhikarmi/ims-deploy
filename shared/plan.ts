// Message parser, site matching and plan building.
// The browser uses this for the live preview; the server runs it again before deploying.
import type { BackendTarget, FrontendTarget, ManualInput, Plan, RepoTarget, Scope, Site } from './types.ts'

export const isFolder = (s: string) => /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(s) && !s.includes('..')
export const isService = (s: string) => s === 'nginx' || /^WEB[A-Za-z0-9@._-]*\.service$/i.test(s)
export const isDomain = (s: string) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(s) && s.includes('.')
export const isTag = (s: string) =>
  /^[A-Za-z0-9._/@+-]+$/.test(s) && !/\.\.|\/\/|^[/.]|[/.]$|\.lock$/.test(s)
export const isBranch = (s: string) => isTag(s) && !s.startsWith('-')

export const withServiceSuffix = (s: string) => (s && !s.endsWith('.service') ? `${s}.service` : s)

/** "name-v0.13.0" gives branch "name" and tag "name-v0.13.0". Without "-v<number>" it is a branch only. */
export function parseBranchTag(raw: string): { branch: string; tag: string | null } {
  const m = /^(.*)-v[0-9]+/.exec(raw)
  return m ? { branch: m[1]!, tag: raw } : { branch: raw, tag: null }
}

export interface ParsedMessage {
  domain: string | null
  domainKnown: boolean
  otherDomains: string[]
  backend: { branch: string; tag: string | null } | null
  frontend: { branch: string; tag: string | null } | null
}

export function parseMessage(message: string, sites: Site[]): ParsedMessage {
  const text = message.toLowerCase()
  const configured = [...new Set(sites.map((s) => s.domain))].filter((d) => {
    // Whole domains only, so "newqa.example.com" never matches a configured "qa.example.com".
    const escaped = d.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?<![a-z0-9.-])${escaped}(?![a-z0-9-]|\\.[a-z0-9])`).test(text)
  })
  const generic = message.match(/[a-zA-Z0-9.-]+\.(?:himshang\.com\.np|[a-z]{2,})/g)

  // [ \t] rather than \s: an empty "frontend:" line must not swallow the next line.
  const line = (name: string) => {
    const m = new RegExp(`^[ \\t]*${name}[ \\t]*:[ \\t]*(\\S+)`, 'im').exec(message)
    return m ? parseBranchTag(m[1]!) : null
  }
  return {
    domain: configured[0] ?? generic?.at(-1) ?? null,
    domainKnown: configured.length > 0,
    otherDomains: configured.slice(1),
    backend: line('backend'),
    frontend: line('frontend'),
  }
}

/** First keyword found in the branch wins; otherwise the domain's default row. */
export function resolveSite(sites: Site[], domain: string, branch: string): Site | null {
  const rows = sites.filter((s) => s.domain.toLowerCase() === domain.toLowerCase())
  const b = branch.toLowerCase()
  return rows.find((s) => s.match && b.includes(s.match.toLowerCase())) ?? rows.find((s) => !s.match) ?? null
}

export const needsIndexFix = (sites: Site[], folder: string) =>
  sites.some((s) => s.fixIndex && s.frontendFolder === folder)

export const siteForBackend = (sites: Site[], folder: string) =>
  sites.find((s) => s.backendFolder === folder) ?? null

function makePlan(
  domain: string | null,
  scope: Scope,
  backend: BackendTarget | null,
  lb: BackendTarget | null,
  frontend: FrontendTarget | null,
): Plan {
  const services = ['nginx', backend?.service, lb?.service].filter((s): s is string => !!s)
  return { domain, scope, backend, lb, frontend, services: [...new Set(services)] }
}

function checkRef(label: string, t: RepoTarget, errors: string[]) {
  if (!isBranch(t.branch)) errors.push(`${label} branch "${t.branch}" is not a valid branch name.`)
  if (t.tag !== null && !isTag(t.tag)) errors.push(`${label} tag "${t.tag}" is not a valid tag name.`)
}

export interface SmartResult {
  parsed: ParsedMessage
  site: Site | null
  /** Every profile configured for the domain, for the manual override. */
  candidates: Site[]
  plan: Plan | null
  errors: string[]
  warnings: string[]
}

export function buildSmartPlan(
  input: { message: string; scope: Scope; siteId?: string | null },
  sites: Site[],
): SmartResult {
  const { scope } = input
  const parsed = parseMessage(input.message, sites)
  const errors: string[] = []
  const warnings: string[] = []
  const candidates = sites.filter((s) => s.domain.toLowerCase() === parsed.domain?.toLowerCase())

  if (!parsed.domain) errors.push('No domain found in the message.')
  else if (!parsed.domainKnown) errors.push(`${parsed.domain} is not set up yet. An admin can add it under Sites.`)
  if (parsed.otherDomains.length)
    warnings.push(`The message also mentions ${parsed.otherDomains.join(', ')}. Only ${parsed.domain} will be deployed.`)

  for (const side of ['backend', 'frontend'] as const) {
    if (scope !== 'both' && scope !== side) continue
    const ref = parsed[side]
    if (!ref) errors.push(`No "${side}:" line found in the message.`)
    else if (!ref.branch)
      errors.push(`The ${side} line has a version but no branch name. Use Manual to pick the branch.`)
    else checkRef(side === 'backend' ? 'Backend' : 'Frontend', { folder: '', ...ref }, errors)
  }

  // Frontend-only messages may have no backend line, so fall back to the frontend branch.
  const keyword = parsed.backend?.branch || parsed.frontend?.branch || ''
  const site =
    candidates.find((s) => s.id === input.siteId) ??
    (parsed.domain && parsed.domainKnown ? resolveSite(sites, parsed.domain, keyword) : null)
  if (parsed.domainKnown && !site && keyword)
    errors.push(`${parsed.domain} has no default profile, and "${keyword}" matches none of its keywords.`)

  let plan: Plan | null = null
  if (!errors.length && site) {
    const be = scope !== 'frontend' ? parsed.backend : null
    const fe = scope !== 'backend' ? parsed.frontend : null
    plan = makePlan(
      site.domain,
      scope,
      be && { folder: site.backendFolder, ...be, service: site.backendService },
      be && site.lbFolder ? { folder: site.lbFolder, ...be, service: site.lbService } : null,
      fe && { folder: site.frontendFolder, ...fe, fixIndex: needsIndexFix(sites, site.frontendFolder) },
    )
  }
  return { parsed, site, candidates, plan, errors, warnings }
}

export function buildManualPlan(input: ManualInput, sites: Site[]): { plan: Plan | null; errors: string[] } {
  const errors: string[] = []
  const { scope } = input
  const clean = (t: RepoTarget) => ({ folder: t.folder, branch: t.branch, tag: t.tag || null })

  const check = (label: string, t: RepoTarget, service?: string) => {
    if (!t.folder) return void errors.push(`Choose a ${label.toLowerCase()} folder.`)
    if (!isFolder(t.folder)) return void errors.push(`${label} folder "${t.folder}" is not a valid folder name.`)
    if (!t.branch) return void errors.push(`Choose a ${label.toLowerCase()} branch.`)
    checkRef(label, clean(t), errors)
    if (service === '') errors.push(`Choose a ${label.toLowerCase()} service.`)
    else if (service !== undefined && (!isService(service) || service === 'nginx'))
      errors.push(`${label} service "${service}" must look like WEB*.service.`)
  }

  let backend: BackendTarget | null = null
  let lb: BackendTarget | null = null
  let frontend: FrontendTarget | null = null
  if (scope !== 'frontend') {
    check('Backend', input.backend, input.backend.service)
    backend = { ...clean(input.backend), service: input.backend.service }
    // The pair always comes from Sites, so a load-balance copy can never be forgotten.
    const pair = siteForBackend(sites, input.backend.folder)
    if (pair?.lbFolder && input.backend.branch) {
      const target = { ...input.lb, folder: pair.lbFolder }
      check('Load balance', target, target.service)
      lb = { ...clean(target), service: target.service }
    }
  }
  if (scope !== 'backend') {
    check('Frontend', input.frontend)
    frontend = { ...clean(input.frontend), fixIndex: needsIndexFix(sites, input.frontend.folder) }
  }
  if (errors.length) return { plan: null, errors }

  const domains = sites
    .filter((s) => (backend ? s.backendFolder === backend.folder : s.frontendFolder === frontend?.folder))
    .map((s) => s.domain)
  return { plan: makePlan(domains[0] ?? null, scope, backend, lb, frontend), errors }
}

/** Validates a site from the settings form. Returns a message per field. */
export function checkSite(site: Omit<Site, 'id'>, others: Site[]): Partial<Record<keyof Site, string>> {
  const e: Partial<Record<keyof Site, string>> = {}
  if (!isDomain(site.domain)) e.domain = 'Enter a domain such as qa.himshang.com.np.'
  if (site.match && !/^[A-Za-z0-9._/@+-]+$/.test(site.match)) e.match = 'Use only characters allowed in branch names.'
  if (others.some((s) => s.domain.toLowerCase() === site.domain.toLowerCase() && s.match.toLowerCase() === site.match.toLowerCase()))
    e.match = site.match ? 'This domain already uses that keyword.' : 'This domain already has a default profile.'
  if (!isFolder(site.backendFolder)) e.backendFolder = 'Enter the folder name only, without a path.'
  if (!isFolder(site.frontendFolder)) e.frontendFolder = 'Enter the folder name only, without a path.'
  const service = (s: string) => isService(s) && s !== 'nginx'
  if (!service(site.backendService)) e.backendService = 'Must look like WEB*.service.'
  if (site.lbFolder && !isFolder(site.lbFolder)) e.lbFolder = 'Enter the folder name only, without a path.'
  if (site.lbFolder && site.lbFolder === site.backendFolder) e.lbFolder = 'Must differ from the backend folder.'
  if (site.lbFolder && !service(site.lbService)) e.lbService = 'Must look like WEB*.service.'
  if (!site.lbFolder && site.lbService) e.lbFolder = 'Enter the folder this service runs from.'
  return e
}
