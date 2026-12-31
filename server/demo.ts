// Demo mode and tests: real git repositories in a throwaway folder, and pretend services.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ServiceInfo } from '../shared/types.ts'
import { DEFAULT_SITES } from '../shared/default-sites.ts'
import type { Services } from './system.ts'

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com',
  GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com',
}
export const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], { env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()

const page = (version: string) =>
  `<!doctype html>\n<html>\n<head>\n  <base href="/">\n  <title>${version}</title>\n</head>\n<body>${version}</body>\n</html>\n`

/** Commits `files` on `branch` in the working copy, optionally tags it, and pushes. */
export function release(work: string, branch: string, tag: string | null, files: Record<string, string | null>, subject: string) {
  const exists = git(work, 'branch', '--list', branch) !== ''
  git(work, 'checkout', '-q', ...(exists ? [branch] : ['-b', branch, 'main']))
  for (const [name, text] of Object.entries(files)) {
    if (text === null) rmSync(join(work, name))
    else writeFileSync(join(work, name), text)
  }
  git(work, 'add', '-A')
  git(work, 'commit', '-q', '-m', subject)
  if (tag) git(work, 'update-ref', `refs/tags/${tag}`, 'HEAD')
  git(work, 'push', '-q', 'origin', branch, ...(tag ? [`refs/tags/${tag}`] : []))
}

export function createSandbox(root: string, folders?: string[]) {
  const dirs = { backend: join(root, 'backend'), frontend: join(root, 'frontend'), origin: join(root, 'origin') }
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true })
  const conf = join(root, 'helper.conf')
  writeFileSync(conf, `BACKEND_BASE=${dirs.backend}\nFRONTEND_BASE=${dirs.frontend}\n`)

  const work = { backend: join(root, 'work-backend'), frontend: join(root, 'work-frontend') }
  for (const kind of ['backend', 'frontend'] as const) {
    const origin = join(dirs.origin, `${kind}.git`)
    // symbolic-ref instead of "init -b", which old git versions do not have.
    git(root, 'init', '-q', '--bare', origin)
    git(root, 'init', '-q', work[kind])
    for (const dir of [origin, work[kind]]) git(dir, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(work[kind], 'remote', 'add', 'origin', origin)
    writeFileSync(join(work[kind], kind === 'backend' ? 'app.txt' : 'index.html'), kind === 'backend' ? 'v0\n' : page('v0'))
    git(work[kind], 'add', '-A')
    git(work[kind], 'commit', '-q', '-m', 'First version')
    git(work[kind], 'push', '-q', 'origin', 'main')
  }

  const b = (branch: string, version: string, subject: string, tag = `${branch}-${version}`) =>
    release(work.backend, branch, tag, { 'app.txt': `${branch} ${version}\n` }, subject)
  const f = (branch: string, version: string, subject: string, tag = `${branch}-${version}`) =>
    release(work.frontend, branch, tag, { 'index.html': page(`${branch} ${version}`) }, subject)
  b('variantBEQA', 'v0.1.0', 'Add variant stock report')
  b('preReleaseVariantBE', 'v0.12.0', 'Fix sales return rounding')
  b('preReleaseVariantBE', 'v0.13.0', 'Speed up item search')
  b('preReleaseVariantBE', 'v0.2.0', 'Add batch import', '-v0.2.0')
  b('accountBEQA', 'v1.4.0', 'Add ledger export')
  f('preReleaseWEBPOS-Variant', 'v0.1.0', 'New billing screen')
  f('preReleaseWEBPOS-Variant', 'v0.2.0', 'Fix barcode focus')
  f('preReleaseWebAccount', 'v0.8.0', 'New voucher layout')
  f('preReleaseWebAccount', 'v0.9.0', 'Fix trial balance totals')
  // A bad release without index.html, to show the automatic restore.
  release(work.frontend, 'preReleaseWebAccount', 'preReleaseWebAccount-v0.9.1', { 'index.html': null, 'main.js': '//\n' }, 'Move build output')
  f('preReleaseWebAccount', 'v0.9.2', 'Restore build output')

  const clone = (kind: 'backend' | 'frontend', folder: string, branch: string, href?: string) => {
    if (folders && !folders.includes(folder)) return
    const dir = join(dirs[kind], folder)
    git(root, 'clone', '-q', '-b', branch, join(dirs.origin, `${kind}.git`), dir)
    if (href) writeFileSync(join(dir, 'index.html'), page('live').replace('href="/"', `href="${href}"`))
  }
  for (const s of DEFAULT_SITES) {
    clone('backend', s.backendFolder, s.match ? 'accountBEQA' : 'variantBEQA')
    if (s.lbFolder) clone('backend', s.lbFolder, s.match ? 'accountBEQA' : 'main')
    clone('frontend', s.frontendFolder, s.match ? 'preReleaseWebAccount' : 'preReleaseWEBPOS-Variant', s.fixIndex ? '/account/' : undefined)
  }
  return { ...dirs, work, conf }
}

/** Services that exist only in memory. `failNext` makes the next restarts of a service fail.
 *  `crashNext` lets the next restart work, and stops the service that many milliseconds later. */
export class FakeServices implements Services {
  readonly failNext = new Map<string, number>()
  readonly crashNext = new Map<string, number>()
  readonly restarts: string[] = []
  private units = new Map<string, ServiceInfo>()
  private delay: number
  private nextPid = 21840

  constructor(delay = 0) {
    this.delay = delay
    const names = DEFAULT_SITES.flatMap((s) => [s.backendService, s.lbService]).filter(Boolean)
    for (const name of ['nginx', ...names]) this.units.set(name, this.up(name, Date.now() - 86_400_000 * 3))
  }

  private up(name: string, since: number): ServiceInfo {
    const pid = (this.nextPid += 37)
    return { name, exists: true, state: 'active', sub: 'running', pid, since, memory: (90 + (pid % 160)) * 1_048_576 }
  }

  async show(name: string): Promise<ServiceInfo> {
    return this.units.get(name) ?? { name, exists: false, state: 'inactive', sub: 'dead', pid: 0, since: null, memory: null }
  }
  async list() {
    return [...this.units.values()].filter((u) => u.name !== 'nginx').sort((a, b) => a.name.localeCompare(b.name))
  }
  async logs(name: string, lines: number) {
    const u = await this.show(name)
    const at = (ms: number) => new Date((u.since ?? Date.now()) + ms).toISOString().slice(0, 19)
    const text = u.state === 'active'
      ? [`systemd[1]: Started ${name}.`, `app[${u.pid}]: Now listening on: http://127.0.0.1:5000`, `app[${u.pid}]: Application started.`]
      : [`app[1]: Unhandled exception: could not connect to the database.`, `systemd[1]: ${name}: Main process exited, status=134/ABRT`, `systemd[1]: ${name}: Failed with result 'exit-code'.`]
    return text.slice(-lines).map((l, i) => `${at(i * 300)} ${l}`)
  }
  async restart(name: string) {
    this.restarts.push(name)
    await sleep(this.delay)
    const failures = this.failNext.get(name) ?? 0
    const fail = () => this.units.set(name, { name, exists: true, state: 'failed', sub: 'failed', pid: 0, since: Date.now(), memory: null })
    if (failures > 0) {
      this.failNext.set(name, failures - 1)
      fail()
    } else this.units.set(name, this.up(name, Date.now()))
    const crash = this.crashNext.get(name)
    if (crash !== undefined) setTimeout(fail, crash)
    this.crashNext.delete(name)
    return true
  }
}
