// Plain JSON files under data/. One process owns them, so no database is needed.
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Activity, Deployment, LogLine, Role, Site } from '../shared/types.ts'
import { DEFAULT_SITES } from '../shared/default-sites.ts'

/** Users from before roles existed have none stored. They had full access, so they stay admins. */
export type User = { salt: string; hash: string; role?: Role; mustChange?: boolean; email?: string }
export type StoredDeployment = Deployment & { log: LogLine[] }

/** Writes to a temporary file first, so a crash can never leave half a file. */
export function writeJson(file: string, value: unknown) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

export function readJson<T>(file: string, fallback: T): T {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw e
  }
  try {
    return JSON.parse(text) as T
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`)
  }
}

export class Store {
  readonly dir: string
  sites: Site[]
  private deployments = new Map<number, Deployment>()

  constructor(dir: string) {
    this.dir = dir
    mkdirSync(join(dir, 'deployments'), { recursive: true, mode: 0o700 })
    this.sites = readJson(join(dir, 'sites.json'), [])
    if (!this.sites.length) this.saveSites(structuredClone(DEFAULT_SITES))
    for (const f of readdirSync(join(dir, 'deployments'))) {
      if (!/^\d+\.json$/.test(f)) continue
      try {
        const { log: _log, ...d } = readJson(join(dir, 'deployments', f), null as unknown as StoredDeployment)
        this.deployments.set(d.id, d)
      } catch (e) {
        console.error(`Skipping unreadable deployment: ${(e as Error).message}`)
      }
    }
  }

  saveSites(sites: Site[]) {
    writeJson(join(this.dir, 'sites.json'), sites)
    this.sites = sites
  }

  /** Read fresh each time, so add-user works without a restart. */
  users(): Record<string, User> {
    return readJson(join(this.dir, 'users.json'), {})
  }
  saveUsers(users: Record<string, User>) {
    writeJson(join(this.dir, 'users.json'), users)
  }

  /** One line per event, only ever added to. */
  record(user: string, kind: Activity['kind'], text: string, ip: string) {
    const entry: Activity = { t: Date.now(), user, kind, text, ip }
    appendFileSync(join(this.dir, 'activity.jsonl'), `${JSON.stringify(entry)}\n`, { mode: 0o600 })
  }
  /** Newest first. */
  activity(): Activity[] {
    let text = ''
    try {
      text = readFileSync(join(this.dir, 'activity.jsonl'), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    return text.split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line) as Activity]
      } catch {
        return [] // the empty last line, or one cut off by a power failure
      }
    }).reverse()
  }

  private file = (id: number) => join(this.dir, 'deployments', `${id}.json`)

  list(): Deployment[] {
    return [...this.deployments.values()].sort((a, b) => b.id - a.id)
  }
  nextId(): number {
    // File names count too, so an unreadable record is never overwritten.
    const ids = readdirSync(join(this.dir, 'deployments')).map((f) => parseInt(f, 10) || 0)
    return Math.max(0, ...ids) + 1
  }
  get(id: number): StoredDeployment | null {
    return this.deployments.has(id) ? readJson(this.file(id), null) : null
  }
  save(d: StoredDeployment) {
    const { log: _log, ...head } = d
    this.deployments.set(d.id, structuredClone(head))
    writeJson(this.file(d.id), d)
  }
}
