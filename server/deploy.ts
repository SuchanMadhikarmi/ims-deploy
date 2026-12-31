// Runs one deployment at a time: check, backend, load-balance copy, frontend, restarts, service status.
import type {
  Decision, Deployment, LogLevel, Plan, RepoInfo, RepoKind, RepoTarget, Step, StepKey,
} from '../shared/types.ts'
import { patchBaseHref, readBaseHref } from '../shared/base-href.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Store, StoredDeployment } from './store.ts'
import { reason, type System } from './system.ts'

type RepoStep = 'backend' | 'lb' | 'frontend'
const KIND: Record<RepoStep, RepoKind> = { backend: 'backend', lb: 'backend', frontend: 'frontend' }
const LABEL: Record<RepoStep, string> = { backend: 'Backend', lb: 'Load-balance copy', frontend: 'Frontend' }

export class Busy extends Error {}

const list = (items: string[]) => items.join(', ')

export class Deployer {
  private store: Store
  private sys: System
  /** The lock: set for as long as a deployment or a manual restart is in progress. */
  private current: StoredDeployment | null = null
  private restarting: string | null = null
  private decide: ((d: Decision) => void) | null = null
  private saveTimer: NodeJS.Timeout | null = null
  /** Told about failures: with a step while a decision is needed, without one at the end. */
  onProblem: (d: Deployment, step?: Step) => void = () => {}
  /** Steps already reported, so a failing retry does not send the same email again. */
  private reported = new Set<StepKey>()

  constructor(store: Store, sys: System) {
    this.store = store
    this.sys = sys
  }

  get active(): StoredDeployment | null {
    return this.current
  }

  get(id: number): StoredDeployment | null {
    return this.current?.id === id ? this.current : this.store.get(id)
  }

  /** Called at startup: a deployment still marked as running was cut off by a crash or reboot. */
  async recover() {
    for (const head of this.store.list().filter((d) => d.status === 'running' || d.status === 'paused')) {
      const d = this.store.get(head.id)!
      const step = d.steps.find((s) => s.state === 'running' || s.state === 'failed')
      const notes: string[] = []
      if (d.plan.frontend?.fixIndex) {
        const before = d.steps.find((s) => s.key === 'frontend')?.before
        const r = await this.rollback(d.plan.frontend.folder, before)
        if (r.error) notes.push(`index.html could not be checked: ${r.error}`)
        else if (r.text) notes.push(`${r.text}.`)
      }
      if (step?.state === 'running') {
        step.state = 'failed'
        step.error = 'Interrupted'
        step.endedAt = Date.now()
      }
      d.status = 'interrupted'
      d.choices = []
      d.endedAt = Date.now()
      d.summary = [`IMS Deploy stopped during "${step?.title ?? 'startup'}".`, ...notes, this.outcome(d)].join(' ')
      this.store.save(d)
      this.onProblem(d)
    }
  }

  start(input: { user: string; mode: Deployment['mode']; message: string | null; plan: Plan }): Deployment {
    this.assertFree()
    const { plan } = input
    const step = (key: StepKey, title: string): Step => ({
      key, title, state: 'pending', startedAt: null, endedAt: null, before: null, after: null, notes: [], error: null,
    })
    const steps = [step('check', 'Check')]
    for (const key of ['backend', 'lb', 'frontend'] as const)
      if (plan[key]) steps.push(step(key, LABEL[key]))
    steps.push(step('restart', 'Restart services'), step('verify', 'Service status'))

    const d: StoredDeployment = {
      id: this.store.nextId(), ...input, status: 'running', choices: [], summary: null, steps,
      health: [], createdAt: Date.now(), endedAt: null, log: [],
    }
    this.store.save(d)
    this.current = d
    this.reported.clear()
    this.run(d).catch((e) => {
      console.error(e)
      this.finish(d, 'failed', `Unexpected error: ${(e as Error).message}`)
    })
    return d
  }

  decision(id: number, choice: Decision, user: string) {
    const d = this.current
    if (!d || d.id !== id || d.status !== 'paused' || !this.decide) throw new Busy('This deployment is not waiting for a decision.')
    if (!d.choices.includes(choice)) throw new Busy('That is not possible at this step.')
    const failed = d.steps.find((s) => s.state === 'failed' && !s.notes.includes('Skipped by choice'))
    const text = { retry: 'Retry', continue: 'Continue anyway', stop: 'Stop' }[choice]
    this.log(d, failed?.key ?? 'check', 'info', `${user} chose: ${text}`)
    d.status = 'running'
    d.choices = []
    const resolve = this.decide
    this.decide = null
    resolve(choice)
  }

  /** Restart outside a deployment, from Environments. */
  async restartService(name: string) {
    this.assertFree()
    this.restarting = name
    try {
      const r = await this.sys.restartAndCheck(name)
      return { ...r, log: await this.sys.services.logs(name, 25) }
    } finally {
      this.restarting = null
    }
  }

  private assertFree() {
    if (this.current) throw new Busy(`Deployment #${this.current.id} by ${this.current.user} is still in progress.`)
    if (this.restarting) throw new Busy(`${this.restarting} is being restarted. Try again in a few seconds.`)
  }

  // ---- running ---------------------------------------------------------------

  private async run(d: StoredDeployment) {
    for (const step of d.steps) {
      if (step.state === 'skipped') continue
      while (true) {
        Object.assign(step, { state: 'running', startedAt: Date.now(), endedAt: null, error: null, notes: [], after: null })
        this.changed()
        try {
          if (step.key === 'check') await this.check(d, step)
          else if (step.key === 'restart') await this.restart(d, step)
          else if (step.key === 'verify') await this.verify(d, step)
          else await this.deployRepo(d, step, step.key)
          Object.assign(step, { state: 'done', endedAt: Date.now() })
          break
        } catch (e) {
          Object.assign(step, { state: 'failed', endedAt: Date.now(), error: (e as Error).message })
          // Record where the folder really ended up, even though the step failed.
          const key = step.key
          if (key === 'backend' || key === 'lb' || key === 'frontend')
            step.after = await this.sys.info(KIND[key], d.plan[key]!.folder).catch(() => null)
          this.log(d, step.key, 'error', step.error!)
        }
        // Nothing has been changed yet, so there is nothing to decide.
        if (step.key === 'check') return this.finish(d, 'failed', 'Nothing was changed.')

        d.choices = this.canContinue(d, step.key) ? ['retry', 'continue', 'stop'] : ['retry', 'stop']
        d.status = 'paused'
        const waiting = new Promise<Decision>((r) => (this.decide = r))
        this.changed()
        if (!this.reported.has(step.key)) this.onProblem(d, step)
        this.reported.add(step.key)
        const choice = await waiting
        if (choice === 'retry') continue
        if (choice === 'stop') {
          const changed = d.steps.some((s) => s.state === 'done' && s.key !== 'check')
          return this.finish(d, changed ? 'partial' : 'failed')
        }
        step.notes.push('Skipped by choice')
        if (step.key === 'backend') {
          // Keep both copies on the same version rather than updating only the second one.
          const lb = d.steps.find((s) => s.key === 'lb')
          if (lb) {
            lb.state = 'skipped'
            this.log(d, 'lb', 'warn', 'Skipped because the main backend failed.')
          }
        }
        break
      }
    }
    this.finish(d, d.steps.every((s) => s.state === 'done') ? 'success' : 'partial')
  }

  private canContinue(d: Deployment, key: StepKey): boolean {
    const done = (k: StepKey) => d.steps.some((s) => s.key === k && s.state === 'done')
    if (key === 'backend') return !!d.plan.frontend
    if (key === 'lb') return true
    if (key === 'frontend') return done('backend') || done('lb')
    return false
  }

  /** Looks at everything first, so a typo fails here and leaves the server untouched. */
  private async check(d: StoredDeployment, step: Step) {
    for (const key of ['backend', 'lb', 'frontend'] as const) {
      const t = d.plan[key]
      if (!t) continue
      const kind = KIND[key]
      const before = await this.sys.info(kind, t.folder)
      d.steps.find((s) => s.key === key)!.before = before
      this.log(d, 'check', 'info', `${t.folder} is on ${describe(before)}`)
      await this.git(d, 'check', ['fetch', kind, t.folder], `git fetch origin`)
      await this.git(d, 'check', ['check-branch', kind, t.folder, t.branch], `git ls-remote origin ${t.branch}`)
      if (t.tag) await this.git(d, 'check', ['fetch-tag', kind, t.folder, t.tag], `git fetch origin tag ${t.tag}`)
      if (key === 'frontend' && d.plan.frontend!.fixIndex) {
        const href = readBaseHref(await this.sys.readIndex(t.folder))
        if (!href) throw new Error(`No <base href> found in ${t.folder}/index.html.`)
      }
      this.log(d, 'check', 'ok', `${t.folder} is ready for ${t.tag ?? t.branch}`)
    }
    for (const name of d.plan.services) {
      const s = await this.sys.services.show(name)
      if (!s.exists) throw new Error(`Service ${name} does not exist on this server.`)
    }
    step.notes.push('Branches, tags and services found')
  }

  private async deployRepo(d: StoredDeployment, step: Step, key: RepoStep) {
    const t = d.plan[key]!
    if (key === 'frontend' && d.plan.frontend!.fixIndex) await this.deployWithIndexFix(d, step, t)
    else await this.updateFiles(d, key, t)
    step.after = await this.sys.info(KIND[key], t.folder)
    this.log(d, key, 'ok', `${t.folder} is now on ${describe(step.after)}`)
  }

  private async updateFiles(d: StoredDeployment, key: RepoStep, t: RepoTarget) {
    const kind = KIND[key]
    await this.git(d, key, ['checkout', kind, t.folder, t.branch], `git checkout ${t.branch}`)
    await this.git(d, key, ['pull', kind, t.folder, t.branch], `git pull origin ${t.branch}`)
    if (t.tag) await this.git(d, key, ['checkout-tag', kind, t.folder, t.tag], `git checkout refs/tags/${t.tag}`)
  }

  /** Keeps this server's <base href>. Any failure puts the original index.html back. */
  private async deployWithIndexFix(d: StoredDeployment, step: Step, t: RepoTarget) {
    const index = (action: string, input?: Buffer) => this.git(d, 'frontend', [action, 'frontend', t.folder], null, input)
    const note = (text: string) => {
      step.notes.push(text)
      this.log(d, 'frontend', 'ok', text)
    }

    const href = readBaseHref(await this.sys.readIndex(t.folder))
    if (!href) throw new Error(`No <base href> found in ${t.folder}/index.html. Nothing was changed.`)
    this.log(d, 'frontend', 'info', `Keeping <base href="${href}">`)
    await index('index-backup')
    note('index.html backed up')
    try {
      await index('index-remove')
      await this.updateFiles(d, 'frontend', t)
      note('New version pulled')
      // git pull does not bring back a deleted file when there is nothing new.
      await this.git(d, 'frontend', ['index-checkout', 'frontend', t.folder], 'git checkout HEAD -- index.html')
      const patched = patchBaseHref(await this.sys.readIndex(t.folder), href)
      await index('index-write', Buffer.from(patched, 'latin1'))
      note(`<base href="${href}"> written`)
      if ((await this.sys.readIndex(t.folder)) !== patched || readBaseHref(patched) !== href)
        throw new Error('index.html does not contain the expected <base href> after writing it.')
      note(`Verified on ${t.tag ?? t.branch}`)
      await index('index-done')
    } catch (e) {
      const r = await this.rollback(t.folder, step.before)
      if (!r.text) throw new Error(`${(e as Error).message} index.html could NOT be restored: ${r.error ?? 'the backup is missing'}. Check ${t.folder} now.`)
      step.notes.push(r.text)
      this.log(d, 'frontend', 'warn', r.text)
      throw e
    }
  }

  /** Puts index.html back, and the other files too, since an old page with new files may not load. */
  private async rollback(folder: string, before: RepoInfo | null | undefined): Promise<{ text?: string; error?: string }> {
    const r = await this.sys.helper(['index-rollback', 'frontend', folder, ...(before ? [before.sha] : [])])
    if (r.code !== 0) return { error: reason(r.err) }
    const out = r.out.toString()
    if (!out.includes('restored')) return {}
    return { text: out.includes('files=ok') && before ? 'Previous version restored' : 'index.html restored, but the other files are still on the new version' }
  }

  private async restart(d: StoredDeployment, step: Step) {
    const done = (k: StepKey) => d.steps.some((s) => s.key === k && s.state === 'done')
    const names = ['nginx']
    if (d.plan.backend && done('backend')) names.push(d.plan.backend.service)
    if (d.plan.lb && done('lb')) names.push(d.plan.lb.service)
    // On a retry, leave alone what is already fine.
    await this.restartEach(d, 'restart', [...new Set(names)].filter((n) => !d.health.some((h) => h.name === n && h.ok)))
    step.notes.push(names.length === 1 ? 'nginx restarted' : `${names.length} services restarted`)
  }

  /** Watches everything that was restarted. An error in the new code often stops a service only after some seconds. */
  private async verify(d: StoredDeployment, step: Step) {
    // Only on a retry: start what went down while it was being watched.
    await this.restartEach(d, 'verify', d.health.filter((h) => !h.ok).map((h) => h.name))
    const { watch, poll } = this.sys.timing
    const seconds = Math.round(watch / 1000)
    this.log(d, 'verify', 'info', `Watching ${list(d.health.map((h) => h.name))} for ${seconds} seconds`)
    const end = Date.now() + watch
    let now = d.health.map((h) => ({ ...h }))
    while (now.every((h) => h.ok) && Date.now() < end) {
      await sleep(poll)
      now = await Promise.all(d.health.map(async (h) => {
        const info = await this.sys.services.show(h.name)
        return { ...h, ...info, ok: info.state === 'active' && info.pid === h.pid }
      }))
    }
    d.health = await Promise.all(now.map(async (h) => ({ ...h, log: await this.sys.services.logs(h.name, 25) })))
    for (const h of d.health) {
      if (h.ok) this.log(d, 'verify', 'ok', `${h.name} is ${h.state} (${h.sub}), PID ${h.pid}`)
      else {
        this.log(d, 'verify', 'error', h.state === 'active' ? `${h.name} crashed and was started again` : `${h.name} is ${h.state} (${h.sub})`)
        for (const l of h.log) this.log(d, 'verify', 'out', l)
      }
    }
    const down = d.health.filter((h) => !h.ok)
    if (down.length) throw new Error(`${list(down.map((h) => h.name))} started, but stopped again soon after. The log shows why.`)
    step.notes.push(`Still running after ${seconds} seconds`)
  }

  private async restartEach(d: StoredDeployment, step: StepKey, names: string[]) {
    const failed: string[] = []
    for (const name of names) {
      this.log(d, step, 'cmd', `systemctl restart ${name}`)
      const { ok, accepted, info } = await this.sys.restartAndCheck(name, (l) => this.log(d, step, 'out', l))
      const log = await this.sys.services.logs(name, 25)
      d.health = [...d.health.filter((h) => h.name !== name), { ...info, ok, log }]
      if (ok) this.log(d, step, 'ok', `${name} is ${info.state} (${info.sub}), PID ${info.pid}`)
      else {
        failed.push(name)
        this.log(d, step, 'error', accepted ? `${name} did not stay up: ${info.state} (${info.sub})` : `${name} could not be restarted. It is ${info.state} (${info.sub}).`)
        for (const l of log) this.log(d, step, 'out', l)
      }
      this.changed()
    }
    if (failed.length) throw new Error(`Could not restart properly: ${list(failed)}. The log shows why.`)
  }

  // ---- helpers ---------------------------------------------------------------

  private async git(d: StoredDeployment, step: StepKey, args: string[], shown: string | null, input?: Buffer) {
    if (shown) this.log(d, step, 'cmd', shown)
    const r = await this.sys.helper(args, { input, onLine: (l) => this.log(d, step, 'out', l) })
    if (r.code === 124 || r.code === 137) throw new Error(`${shown ?? args[0]} timed out.`)
    if (r.code !== 0) throw new Error(reason(r.err) || `${shown ?? args[0]} failed.`)
  }

  private outcome(d: Deployment): string {
    const updated = (['backend', 'lb', 'frontend'] as const).filter((k) => d.steps.some((s) => s.key === k && s.state === 'done'))
    const missed = (['backend', 'lb', 'frontend'] as const).filter((k) => d.plan[k] && !updated.includes(k))
    const wanted = updated.flatMap((k) => (k === 'frontend' ? ['nginx'] : ['nginx', d.plan[k]!.service]))
    const down = [...new Set(wanted)].filter((n) => !d.health.some((h) => h.name === n && h.ok))
    const restarted = d.steps.some((s) => s.key === 'restart' && s.state === 'done')
    return [
      updated.length ? `Updated: ${list(updated.map((k) => d.plan[k]!.folder))}.` : '',
      missed.length ? `Not updated: ${list(missed.map((k) => d.plan[k]!.folder))}.` : '',
      down.length ? `${restarted ? 'Stopped soon after the restart' : 'Not restarted successfully'}: ${list(down)}.` : '',
    ].filter(Boolean).join(' ')
  }

  private finish(d: StoredDeployment, status: 'success' | 'partial' | 'failed', summary = this.outcome(d)) {
    d.status = status
    d.choices = []
    d.summary = summary
    d.endedAt = Date.now()
    const word = { success: 'Deployment finished', partial: 'Deployment partly failed', failed: 'Deployment failed' }[status]
    this.log(d, d.steps.findLast((s) => s.state !== 'pending')?.key ?? 'check', status === 'success' ? 'ok' : 'error', `${word}. ${summary}`)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.current = null
    this.decide = null
    this.store.save(d)
    // Also after a success, when people were told earlier that it needed help.
    if (status !== 'success' || this.reported.size) this.onProblem(d)
  }

  private log(d: StoredDeployment, step: StepKey, level: LogLevel, text: string) {
    d.log.push({ n: d.log.length + 1, t: Date.now(), step, level, text })
    this.saveTimer ??= setTimeout(() => this.changed(), 500)
  }

  private changed() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (this.current) this.store.save(this.current)
  }
}

function describe(r: RepoInfo): string {
  return `${r.branch || r.tags[0] || 'a detached commit'} (${r.sha.slice(0, 7)} ${r.subject})`
}
