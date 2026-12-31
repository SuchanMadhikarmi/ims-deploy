// Everything that touches the server: git through the helper, systemctl and journalctl.
import { spawn } from 'node:child_process'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { RepoInfo, RepoKind, ServiceInfo } from '../shared/types.ts'
import { isFolder, isService } from '../shared/plan.ts'

export interface RunOptions {
  onLine?: (line: string) => void
  input?: Buffer
}

/** Runs a program without a shell. Never rejects; a missing program gives code 127. */
export function run(cmd: string[], opts: RunOptions = {}): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((done) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let err = ''
    const lines = () => {
      let rest = ''
      const emit = (s: string) => {
        // Strip colour codes; for progress output keep only the final state of the line.
        const clean = s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r$/, '').split('\r').at(-1)!
        if (clean.trim()) opts.onLine?.(clean)
      }
      return {
        push(s: string) {
          const parts = (rest + s).split('\n')
          rest = parts.pop()!
          parts.forEach(emit)
        },
        end: () => emit(rest),
      }
    }
    const o = lines()
    const e = lines()
    child.stdout.on('data', (d: Buffer) => (out.push(d), o.push(d.toString())))
    child.stderr.on('data', (d: Buffer) => ((err += d), e.push(d.toString())))
    child.stdin.on('error', () => {})
    child.stdin.end(opts.input)
    child.on('error', (x) => done({ code: 127, out: Buffer.alloc(0), err: x.message }))
    child.on('close', (code) => {
      o.end()
      e.end()
      done({ code: code ?? 1, out: Buffer.concat(out), err: err.trim() })
    })
  })
}

/** The most useful line of a git error, rather than just the last one ("Aborting"). */
export function reason(err: string): string {
  const lines = err.split('\n').map((l) => l.trim()).filter(Boolean)
  const ours = lines.at(-1) ?? ''
  return lines.find((l) => /^(error|fatal):/.test(l) && !/^[A-Z].*\.$/.test(ours)) ?? ours
}

export interface Services {
  list(): Promise<ServiceInfo[]>
  show(name: string): Promise<ServiceInfo>
  logs(name: string, lines: number): Promise<string[]>
  restart(name: string, onLine?: (line: string) => void): Promise<boolean>
}

export class System {
  readonly helperCmd: string[]
  readonly bases: Record<RepoKind, string>
  readonly services: Services
  /** How long a restarted service gets to come up, and must then stay up. At the end all of them are watched for longer. */
  readonly timing: { poll: number; upWithin: number; staysUp: number; watch: number; stepDelay: number }

  constructor(o: {
    helper: string[]
    backendBase: string
    frontendBase: string
    services?: Services
    timing?: Partial<System['timing']>
  }) {
    this.helperCmd = o.helper
    this.bases = { backend: o.backendBase, frontend: o.frontendBase }
    this.services = o.services ?? new Systemd(this.helperCmd)
    this.timing = { poll: 500, upWithin: 5000, staysUp: 2000, watch: 30_000, stepDelay: 0, ...o.timing }
  }

  async helper(args: string[], opts?: RunOptions) {
    if (this.timing.stepDelay) await sleep(this.timing.stepDelay)
    return run([...this.helperCmd, ...args], opts)
  }

  private async read(args: string[]): Promise<string> {
    const r = await run([...this.helperCmd, ...args])
    if (r.code !== 0) throw new Error(reason(r.err) || `${args[0]} failed`)
    return r.out.toString()
  }

  async info(kind: RepoKind, folder: string): Promise<RepoInfo> {
    const [branch = '', tags = '', sha = '', time = '0', ...subject] = (await this.read(['info', kind, folder])).split('\n')
    return { branch, tags: tags.split(' ').filter(Boolean), sha, time: Number(time) * 1000, subject: subject.join(' ').trim() }
  }

  async readIndex(folder: string): Promise<string> {
    // latin1 keeps every byte exactly as it is, whatever the file's encoding.
    const r = await run([...this.helperCmd, 'index-read', 'frontend', folder])
    if (r.code !== 0) throw new Error(r.err || 'Could not read index.html')
    return r.out.toString('latin1')
  }

  async refs(kind: RepoKind, folder: string, refresh: boolean) {
    let fetchError: string | null = null
    if (refresh) {
      try {
        await this.read(['fetch', kind, folder])
        await this.read(['fetch-tags', kind, folder])
      } catch (e) {
        fetchError = (e as Error).message
      }
    }
    const [branches, tags, info] = await Promise.all([
      this.read(['branches', kind, folder]),
      this.read(['tags', kind, folder]),
      this.info(kind, folder),
    ])
    const prefix = 'refs/remotes/origin/'
    return {
      branches: branches.split('\n').filter((b) => b.startsWith(prefix) && b !== `${prefix}HEAD`).map((b) => b.slice(prefix.length)),
      tags: tags.split('\n').filter(Boolean).slice(0, 500),
      info,
      fetchError,
    }
  }

  /** Folders that contain a git repository. */
  async folders(kind: RepoKind): Promise<string[]> {
    const base = this.bases[kind]
    const names = (await readdir(base)).filter(isFolder)
    const found = await Promise.all(
      names.map((n) => access(join(base, n, '.git')).then(() => n, (e) => (e.code === 'EACCES' ? n : null))),
    )
    return found.filter((n): n is string => !!n).sort()
  }

  /** Restarts a service, then makes sure it comes up and stays up. */
  async restartAndCheck(name: string, onLine?: (line: string) => void): Promise<{ ok: boolean; accepted: boolean; info: ServiceInfo }> {
    const accepted = await this.services.restart(name, onLine)
    let info = await this.services.show(name)
    if (!accepted) return { ok: false, accepted, info }
    const deadline = Date.now() + this.timing.upWithin
    while (info.state !== 'active' && Date.now() < deadline) {
      await sleep(this.timing.poll)
      info = await this.services.show(name)
    }
    if (info.state !== 'active') return { ok: false, accepted, info }
    const { pid } = info
    await sleep(this.timing.staysUp)
    info = await this.services.show(name)
    return { ok: info.state === 'active' && info.pid === pid, accepted, info }
  }
}

/** Older systemd versions do not measure memory by default, so ask the kernel about the main process. */
async function processMemory(pid: number): Promise<number | null> {
  if (!pid) return null
  const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '')
  const kb = /^VmRSS:\s*(\d+) kB/m.exec(status)?.[1]
  return kb ? Number(kb) * 1024 : null
}

class Systemd implements Services {
  private helperCmd: string[]
  constructor(helperCmd: string[]) {
    this.helperCmd = helperCmd
  }

  async show(name: string): Promise<ServiceInfo> {
    const props = 'LoadState,ActiveState,SubState,MainPID,ExecMainStartTimestampMonotonic,MemoryCurrent'
    const r = await run(['systemctl', 'show', name, `--property=${props}`, '--no-pager'])
    const p = Object.fromEntries(r.out.toString().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    // Microseconds on the monotonic clock, which hrtime reads too.
    const started = Number(p.ExecMainStartTimestampMonotonic)
    const now = Number(process.hrtime.bigint()) / 1000
    const pid = Number(p.MainPID) || 0
    return {
      name,
      exists: p.LoadState === 'loaded',
      state: p.ActiveState || 'unknown',
      sub: p.SubState || 'unknown',
      pid,
      since: pid && started ? Math.round(Date.now() - (now - started) / 1000) : null,
      memory: /^\d{1,15}$/.test(p.MemoryCurrent ?? '') ? Number(p.MemoryCurrent) : await processMemory(pid),
    }
  }

  async list(): Promise<ServiceInfo[]> {
    const names = async (cmd: string) => {
      const r = await run(['systemctl', cmd, '--type=service', '--all', '--plain', '--no-legend', '--no-pager'])
      return r.out.toString().split('\n').map((l) => l.trim().split(/\s+/)[0]!).filter((n) => n !== 'nginx' && isService(n))
    }
    let found = await names('list-units')
    if (!found.length) found = await names('list-unit-files')
    const all = await Promise.all([...new Set(found)].sort().map((n) => this.show(n)))
    return all.filter((s) => s.exists)
  }

  async logs(name: string, lines: number): Promise<string[]> {
    const r = await run([...this.helperCmd, 'logs', name, String(lines)])
    return (r.out.toString() || r.err).split('\n').filter(Boolean)
  }

  async restart(name: string, onLine?: (line: string) => void): Promise<boolean> {
    return (await run([...this.helperCmd, 'restart', name], { onLine })).code === 0
  }
}
