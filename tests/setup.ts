import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSandbox, FakeServices } from '../server/demo.ts'
import { Deployer } from '../server/deploy.ts'
import { Store } from '../server/store.ts'
import { System } from '../server/system.ts'
import { DEFAULT_SITES } from '../shared/default-sites.ts'
import { buildSmartPlan } from '../shared/plan.ts'
import type { Scope } from '../shared/types.ts'

export const HELPER = resolve(import.meta.dirname, '../helper/ims-deploy-helper')

export function setup(folders?: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'ims-deploy-test-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  const box = createSandbox(root, folders)
  process.env.IMS_HELPER_CONF = box.conf
  const services = new FakeServices()
  const sys = new System({
    helper: [HELPER], backendBase: box.backend, frontendBase: box.frontend, services,
    timing: { poll: 5, upWithin: 30, staysUp: 5, watch: 60 },
  })
  const store = new Store(join(root, 'data'))
  const deployer = new Deployer(store, sys)

  const plan = (scope: Scope, be: string | null, fe: string | null, domain: string) => {
    const message = [fe && `frontend: ${fe}`, be && `backend: ${be}`, `in ${domain}`].filter(Boolean).join('\n')
    const r = buildSmartPlan({ message, scope }, DEFAULT_SITES)
    if (!r.plan) throw new Error(r.errors.join(' '))
    return r.plan
  }
  /** Waits until the deployment needs a decision or has ended. */
  const settle = async (id: number) => {
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(5)) {
      const d = deployer.get(id)!
      if (d.status !== 'running') return structuredClone(d)
    }
    throw new Error('Deployment did not settle')
  }
  const start = (p: ReturnType<typeof plan>) => settle(deployer.start({ user: 'tester', mode: 'smart', message: null, plan: p }).id)
  const file = (kind: 'backend' | 'frontend', folder: string, name: string) => readFileSync(join(box[kind], folder, name), 'utf8')
  return { root, box, services, sys, store, deployer, plan, start, settle, file }
}
