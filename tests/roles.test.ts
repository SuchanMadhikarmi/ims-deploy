import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './setup.ts'
import { hashPassword } from '../server/auth.ts'
import { buildApp } from '../server/app.ts'
import { buildSmartPlan } from '../shared/plan.ts'
import type { Activity, Person } from '../shared/types.ts'

const t = setup(['WEBPOSREDIRECT', 'WEBPOSREDIRECTFRONT'])
// "devops" has no role, exactly like the account created before roles existed.
t.store.saveUsers({ devops: await hashPassword('devops-password') })
const app = buildApp(t.store, t.sys, t.deployer)
const headers = { 'x-ims-deploy': '1' }
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

async function signIn(username: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { username, password } })
  let session = r.cookies[0]?.value ?? ''
  return async (method: Method, url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers, cookies: { session }, ...(payload && { payload }) })
    const fresh = res.cookies.find((c) => c.name === 'session')?.value
    if (fresh) session = fresh
    return { code: res.statusCode, body: res.json() }
  }
}
type Call = Awaited<ReturnType<typeof signIn>>
const admin = await signIn('devops', 'devops-password')

async function addPerson(name: string, role: string): Promise<Call> {
  const { body } = await admin('POST', '/api/users', { name, role })
  const call = await signIn(name, body.password)
  assert.equal((await call('POST', '/api/password', { current: body.password, next: `${name}-own-password` })).code, 200)
  return call
}

test('an account from before roles existed is an admin', async () => {
  assert.equal((await admin('GET', '/api/state')).body.role, 'admin')
})

test('a new person must replace the temporary password before doing anything', async () => {
  const { body } = await admin('POST', '/api/users', { name: 'Sita', role: 'qa' })
  assert.match(body.password, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)
  const sita = await signIn('sita', body.password)
  assert.equal((await sita('GET', '/api/state')).body.mustChange, true)
  assert.equal((await sita('GET', '/api/deployments')).code, 403)
  assert.equal((await sita('POST', '/api/deployments', {})).code, 403)
  for (const next of ['short', body.password]) assert.equal((await sita('POST', '/api/password', { current: body.password, next })).code, 400)
  assert.equal((await sita('POST', '/api/password', { current: 'wrong', next: 'sita-own-password' })).code, 400)
  assert.equal((await sita('POST', '/api/password', { current: body.password, next: 'sita-own-password' })).code, 200)
  assert.equal((await sita('GET', '/api/deployments')).code, 200)
  assert.equal((await (await signIn('sita', body.password))('GET', '/api/state')).code, 401)
})

test('QA can look and deploy, but every setup action is refused by the server', async () => {
  const hari = await addPerson('hari', 'qa')
  for (const url of ['/api/state', '/api/sites', '/api/environments', '/api/services', '/api/services/nginx/logs', '/api/deployments'])
    assert.equal((await hari('GET', url)).code, 200, url)

  const { id: _id, ...site } = t.store.sites[0]!
  const before = JSON.stringify([t.store.sites, Object.keys(t.store.users())])
  const refused: [Method, string, object?][] = [
    ['POST', '/api/services/nginx/restart'], ['POST', '/api/sites', { ...site, domain: 'x.example.com' }],
    ['PUT', '/api/sites/variantqa', site], ['DELETE', '/api/sites/variantqa'],
    ['GET', '/api/users'], ['GET', '/api/activity'], ['POST', '/api/users', { name: 'mate', role: 'admin' }],
    ['PUT', '/api/users/hari', { role: 'admin' }], ['PUT', '/api/users/devops', { role: 'qa' }],
    ['POST', '/api/users/devops/reset'], ['DELETE', '/api/users/devops'],
  ]
  for (const [method, url, body] of refused) assert.equal((await hari(method, url, body)).code, 403, `${method} ${url}`)
  assert.equal(JSON.stringify([t.store.sites, Object.keys(t.store.users())]), before)
  assert.deepEqual(t.services.restarts, [])

  const message = 'backend: variantBEQA-v0.1.0\nin webredirect.himshang.com.np'
  const { plan } = buildSmartPlan({ message, scope: 'backend' }, t.store.sites)
  // A made-up name in the request must not end up in the history.
  const r = await hari('POST', '/api/deployments', { mode: 'smart', scope: 'backend', message, confirmed: plan, user: 'devops' })
  assert.equal(r.code, 200)
  assert.equal((await t.settle(r.body.id)).user, 'hari')
})

test('role changes and removal take effect immediately, also in open sessions', async () => {
  const gita = await addPerson('gita', 'qa')
  assert.equal((await gita('GET', '/api/users')).code, 403)
  assert.equal((await admin('PUT', '/api/users/gita', { role: 'admin' })).code, 200)
  assert.equal((await gita('GET', '/api/users')).code, 200)
  assert.equal((await admin('POST', '/api/users/gita/reset')).code, 200)
  assert.equal((await gita('GET', '/api/state')).code, 401)
  assert.equal((await admin('DELETE', '/api/users/gita')).code, 200)
  assert.equal((await (await signIn('gita', 'gita-own-password'))('GET', '/api/state')).code, 401)
})

test('admins cannot lock themselves out, and bad input is refused', async () => {
  for (const [m, u, b] of [['DELETE', '/api/users/devops'], ['PUT', '/api/users/devops', { role: 'qa' }], ['POST', '/api/users/devops/reset']] as [Method, string, object?][])
    assert.equal((await admin(m, u, b)).code, 400, u)
  assert.equal((await admin('DELETE', '/api/users/nobody')).code, 404)
  for (const body of [{ name: 'a b', role: 'qa' }, { name: 'ok', role: 'root' }, { name: 'ok' }, { name: 'devops', role: 'qa' }, { name: '__proto__', role: 'qa' }])
    assert.equal((await admin('POST', '/api/users', body)).code, 400, JSON.stringify(body))
})

test('the activity log names the person behind every action', async () => {
  await admin('POST', '/api/services/nginx/restart')
  await signIn('hari', 'wrong-password')
  await signIn('my-secret-typed-here', 'x')
  const log = (await admin('GET', '/api/activity')).body as Activity[]
  const lines = log.map((a) => `${a.user} ${a.text}`)
  for (const line of ['devops restarted nginx', 'devops added hari to QA', 'devops moved gita to DevOps', 'devops removed gita', 'hari signed in', 'hari failed to sign in', 'sita changed their password'])
    assert.ok(lines.includes(line), line)
  assert.ok(lines.some((l) => /^hari started deployment #1 on webredirect\S+: variantBEQA-v0\.1\.0$/.test(l)))
  assert.ok(!JSON.stringify(log).includes('my-secret-typed-here'))
  assert.ok(log[0]!.t >= log.at(-1)!.t)
  const people = (await admin('GET', '/api/users')).body as Person[]
  assert.deepEqual(people.map((p) => [p.name, p.role, p.deployments]), [['devops', 'admin', 0], ['hari', 'qa', 1], ['sita', 'qa', 0]])
  assert.ok(people.every((p) => p.lastSignIn) && !JSON.stringify(people).includes('hash'))
})
