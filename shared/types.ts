export type Scope = 'both' | 'backend' | 'frontend'
export type RepoKind = 'backend' | 'frontend'

/** One row of data/sites.json: the single source of truth for every screen. */
export interface Site {
  id: string
  domain: string
  /** Case-insensitive text to look for in the branch name. Empty = default for the domain. */
  match: string
  backendFolder: string
  backendService: string
  frontendFolder: string
  lbFolder: string
  lbService: string
  /** Keep this server's <base href> in index.html when deploying the frontend. */
  fixIndex: boolean
}

export interface RepoTarget {
  folder: string
  branch: string
  tag: string | null
}
export interface BackendTarget extends RepoTarget {
  service: string
}
export interface FrontendTarget extends RepoTarget {
  fixIndex: boolean
}

export interface Plan {
  domain: string | null
  scope: Scope
  backend: BackendTarget | null
  lb: BackendTarget | null
  frontend: FrontendTarget | null
  services: string[]
}

export interface ManualInput {
  scope: Scope
  backend: BackendTarget
  lb: BackendTarget
  frontend: RepoTarget
}

export interface RepoInfo {
  /** Empty when a tag or commit is checked out directly. */
  branch: string
  tags: string[]
  sha: string
  time: number
  subject: string
}

export interface ServiceInfo {
  name: string
  exists: boolean
  state: string
  sub: string
  pid: number
  since: number | null
  memory: number | null
}

export type StepKey = 'check' | 'backend' | 'lb' | 'frontend' | 'restart'
export type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export interface Step {
  key: StepKey
  title: string
  state: StepState
  startedAt: number | null
  endedAt: number | null
  before: RepoInfo | null
  after: RepoInfo | null
  /** Milestones inside the step, such as "index.html backed up". */
  notes: string[]
  error: string | null
}

export type LogLevel = 'info' | 'cmd' | 'out' | 'ok' | 'warn' | 'error'
export interface LogLine {
  n: number
  t: number
  step: StepKey
  level: LogLevel
  text: string
}

export type Health = ServiceInfo & { ok: boolean; log: string[] }
export type Status = 'running' | 'paused' | 'success' | 'partial' | 'failed' | 'interrupted'
export type Decision = 'retry' | 'continue' | 'stop'

export interface Deployment {
  id: number
  user: string
  mode: 'smart' | 'manual'
  message: string | null
  plan: Plan
  status: Status
  /** What may be done while paused. */
  choices: Decision[]
  summary: string | null
  steps: Step[]
  health: Health[]
  createdAt: number
  endedAt: number | null
}

export interface Environment {
  site: Site
  backend: RepoInfo | null
  lb: RepoInfo | null
  frontend: RepoInfo | null
  baseHref: string | null
  backendService: ServiceInfo | null
  lbService: ServiceInfo | null
}
