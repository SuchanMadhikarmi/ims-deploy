import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup } from './setup.ts'
import { Busy, Deployer } from '../server/deploy.ts'
import { Store } from '../server/store.ts'

const QA = 'variantqa.himshang.com.np'
const t = setup(['WEBPOSVARIANTQA', 'WEBPOSLOADONE', 'WEBPOSVARIANTQAFRONT'])
const state = (d: { steps: { key: string; state: string }[] }) => Object.fromEntries(d.steps.map((s) => [s.key, s.state]))
const dirty = () => appendFileSync(join(t.box.backend, 'WEBPOSVARIANTQA', 'app.txt'), 'local edit\n')
const { git } = await import('../server/demo.ts')
const clean = () => git(join(t.box.backend, 'WEBPOSVARIANTQA'), 'checkout', '-q', '--', '.')

test('a wrong tag on either side fails before anything changes', async () => {
  const before = t.file('backend', 'WEBPOSVARIANTQA', 'app.txt')
  const d = await t.start(t.plan('both', 'preReleaseVariantBE-v0.13.0', 'preReleaseWEBPOS-Variant-v9.9.9', QA))
  assert.equal(d.status, 'failed')
  assert.match(d.steps[0]!.error!, /v9\.9\.9/)
  assert.equal(t.file('backend', 'WEBPOSVARIANTQA', 'app.txt'), before)
  assert.deepEqual(t.services.restarts, [])
  assert.equal(t.deployer.active, null)
})

test('deploys both sides and the load-balance copy, then restarts everything', async () => {
  const d = await t.start(t.plan('both', 'preReleaseVariantBE-v0.13.0', 'preReleaseWEBPOS-Variant-v0.1.0', QA))
  assert.equal(d.status, 'success', d.summary!)
  for (const f of ['WEBPOSVARIANTQA', 'WEBPOSLOADONE']) assert.equal(t.file('backend', f, 'app.txt'), 'preReleaseVariantBE v0.13.0\n')
  assert.match(t.file('frontend', 'WEBPOSVARIANTQAFRONT', 'index.html'), /Variant v0\.1\.0/)
  assert.deepEqual(t.services.restarts, ['nginx', 'WEBPOSVARIANTQA.service', 'WEBPOSLOADONE.service'])
  const be = d.steps.find((s) => s.key === 'backend')!
  assert.equal(be.before!.branch, 'variantBEQA')
  assert.equal(be.after!.branch, '')
  assert.ok(be.after!.tags.includes('preReleaseVariantBE-v0.13.0'))
  assert.notEqual(be.before!.sha, be.after!.sha)
})

test('deploys a tag that starts with a dash, and a branch without a tag', async () => {
  const p = t.plan('backend', 'preReleaseVariantBE', null, QA)
  p.backend!.tag = p.lb!.tag = '-v0.2.0'
  assert.equal((await t.start(p)).status, 'success')
  assert.equal(t.file('backend', 'WEBPOSLOADONE', 'app.txt'), 'preReleaseVariantBE v0.2.0\n')
  const d = await t.start(t.plan('backend', 'variantBEQA', null, QA))
  assert.equal(d.status, 'success')
  assert.equal(d.steps[1]!.after!.branch, 'variantBEQA')
})

test('a main backend failure is never hidden, and stopping changes nothing else', async () => {
  dirty()
  t.services.restarts.length = 0
  const p = t.plan('both', 'preReleaseVariantBE-v0.13.0', 'preReleaseWEBPOS-Variant-v0.2.0', QA)
  const d = await t.start(p)
  assert.equal(d.status, 'paused')
  assert.deepEqual(d.choices, ['retry', 'continue', 'stop'])
  assert.deepEqual(state(d), { check: 'done', backend: 'failed', lb: 'pending', frontend: 'pending', restart: 'pending', verify: 'pending' })

  assert.throws(() => t.deployer.start({ user: 'other', mode: 'smart', message: null, plan: p }), Busy)
  await assert.rejects(t.deployer.restartService('nginx'), Busy)

  t.deployer.decision(d.id, 'stop', 'tester')
  assert.equal((await t.settle(d.id)).status, 'failed')
  assert.throws(() => t.deployer.decision(d.id, 'retry', 'tester'), Busy)
  assert.deepEqual(t.services.restarts, [])
  clean()
})

test('continuing skips the load-balance copy and the failed service', async () => {
  dirty()
  t.services.restarts.length = 0
  const d = await t.start(t.plan('both', 'preReleaseVariantBE-v0.13.0', 'preReleaseWEBPOS-Variant-v0.2.0', QA))
  t.deployer.decision(d.id, 'continue', 'tester')
  const end = await t.settle(d.id)
  assert.equal(end.status, 'partial')
  assert.deepEqual(state(end), { check: 'done', backend: 'failed', lb: 'skipped', frontend: 'done', restart: 'done', verify: 'done' })
  assert.deepEqual(t.services.restarts, ['nginx'])
  clean()
})

test('retry works once the cause is fixed', async () => {
  dirty()
  const d = await t.start(t.plan('backend', 'preReleaseVariantBE-v0.13.0', null, QA))
  assert.deepEqual(d.choices, ['retry', 'stop'])
  clean()
  t.deployer.decision(d.id, 'retry', 'tester')
  assert.equal((await t.settle(d.id)).status, 'success')
})

test('a failed restart is never reported as success; retry restarts only that service', async () => {
  t.services.failNext.set('WEBPOSLOADONE.service', 1)
  const d = await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, QA))
  assert.equal(d.status, 'paused')
  assert.equal(d.health.find((h) => h.name === 'WEBPOSLOADONE.service')!.ok, false)
  t.services.restarts.length = 0
  t.deployer.decision(d.id, 'retry', 'tester')
  assert.equal((await t.settle(d.id)).status, 'success')
  assert.deepEqual(t.services.restarts, ['WEBPOSLOADONE.service'])

  t.services.failNext.set('nginx', 1)
  const e = await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, QA))
  t.deployer.decision(e.id, 'stop', 'tester')
  const end = await t.settle(e.id)
  assert.equal(end.status, 'partial')
  assert.match(end.summary!, /Not restarted successfully: nginx\./)
})

test('a service that stops while it is being watched is not a success; retry starts it again', async () => {
  t.services.crashNext.set('WEBPOSLOADONE.service', 30)
  const d = await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, QA))
  assert.equal(d.status, 'paused')
  assert.deepEqual([state(d).restart, state(d).verify], ['done', 'failed'])
  assert.match(d.steps.at(-1)!.error!, /^WEBPOSLOADONE\.service started, but stopped again/)
  assert.deepEqual(d.health.filter((h) => !h.ok).map((h) => [h.name, h.state]), [['WEBPOSLOADONE.service', 'failed']])
  assert.ok(t.deployer.get(d.id)!.log.some((l) => l.step === 'verify' && /Unhandled exception/.test(l.text)))
  t.services.restarts.length = 0
  t.deployer.decision(d.id, 'retry', 'tester')
  const end = await t.settle(d.id)
  assert.equal(end.status, 'success')
  assert.ok(end.health.every((h) => h.ok))
  assert.deepEqual(t.services.restarts, ['WEBPOSLOADONE.service'])

  t.services.crashNext.set('WEBPOSLOADONE.service', 30)
  const e = await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, QA))
  t.deployer.decision(e.id, 'stop', 'tester')
  const stopped = await t.settle(e.id)
  assert.equal(stopped.status, 'partial')
  assert.match(stopped.summary!, /Stopped soon after the restart: WEBPOSLOADONE\.service\./)
  await t.services.restart('WEBPOSLOADONE.service')
})

test('a service that systemd starts again while it is being watched is not a success', async () => {
  const real = t.services.show.bind(t.services)
  t.services.show = async (n) => {
    const s = await real(n)
    const watching = t.deployer.active?.steps.at(-1)!.state === 'running'
    return n === 'nginx' && watching ? { ...s, pid: s.pid + 1 } : s
  }
  const d = await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, QA))
  t.services.show = real
  assert.equal(d.status, 'paused')
  assert.match(d.steps.at(-1)!.error!, /^nginx started, but stopped again/)
  t.deployer.decision(d.id, 'retry', 'tester')
  assert.equal((await t.settle(d.id)).status, 'success')
})

test('a service that comes up and then restarts itself is unhealthy', async () => {
  const real = t.services.show.bind(t.services)
  let pid = 1
  t.services.show = async (n) => ({ ...(await real(n)), pid: pid++ })
  assert.equal((await t.sys.restartAndCheck('nginx')).ok, false)
  t.services.show = real
})

test('history survives a restart of the app', () => {
  const again = new Store(join(t.root, 'data'))
  assert.equal(again.list().length, t.store.list().length)
  assert.ok(again.get(1)!.log.length > 3)
  assert.equal(new Deployer(again, t.sys).active, null)
})
