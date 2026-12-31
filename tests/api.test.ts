import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './setup.ts'
import { hashPassword } from '../server/auth.ts'
import { buildApp } from '../server/app.ts'
import { buildSmartPlan } from '../shared/plan.ts'

const t = setup(['WEBPOSREDIRECT', 'WEBPOSREDIRECTFRONT'])
t.store.saveUsers({ ram: await hashPassword('correct-horse') })
const app = buildApp(t.store, t.sys, t.deployer)
const H = { 'x-ims-deploy': '1' }
const login = (password: string, ip = '10.0.0.1', username = 'Ram') =>
  app.inject({ method: 'POST', url: '/api/login', headers: H, remoteAddress: ip, payload: { username, password } })
const session = (await login('correct-horse')).cookies[0]!.value
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, headers: object = H) =>
  app.inject({ method, url, headers: { ...headers }, cookies: { session }, ...(payload && { payload }) })

test('requires sign-in and the request header', async () => {
  assert.equal((await app.inject({ url: '/api/state' })).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/state', cookies: { session: session.replace('ram', 'sita') } })).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/state', cookies: { session: session.slice(0, -1) + 'x' } })).statusCode, 401)
  assert.equal((await call('POST', '/api/services/nginx/restart', undefined, {})).statusCode, 403)
  assert.equal((await call('GET', '/api/state')).json().user, 'ram')
})

test('blocks an address after thirty wrong passwords, even in parallel and for different names', async () => {
  const codes = (await Promise.all(Array.from({ length: 34 }, (_, i) => login('nope', '10.0.0.9', `someone${i}`)))).map((r) => r.statusCode)
  assert.equal(codes.filter((c) => c === 401).length, 30)
  assert.equal((await login('correct-horse', '10.0.0.9')).statusCode, 429)
  assert.equal((await login('correct-horse')).statusCode, 200)
})

test('deploys only the plan that was confirmed', async () => {
  const message = 'backend: variantBEQA-v0.1.0\nin webredirect.himshang.com.np'
  const { plan } = buildSmartPlan({ message, scope: 'backend' }, t.store.sites)
  const body = { mode: 'smart', scope: 'backend', message, confirmed: plan }
  assert.equal((await call('POST', '/api/deployments', { ...body, confirmed: { ...plan, services: [] } })).statusCode, 409)
  const first = await call('POST', '/api/deployments', body)
  assert.equal(first.statusCode, 200)
  assert.equal((await call('POST', '/api/deployments', body)).statusCode, 409)
  const { id } = first.json()
  assert.equal((await t.settle(id)).status, 'success')
  const all = (await call('GET', `/api/deployments/${id}`)).json()
  const rest = (await call('GET', `/api/deployments/${id}?after=3`)).json()
  assert.equal(rest.log.length, all.log.length - 3)
  // The status afterwards is read live, not from the record.
  const services = async () => Object.fromEntries((await call('GET', `/api/deployments/${id}/services`)).json().map((s: { name: string; state: string }) => [s.name, s.state]))
  assert.deepEqual(await services(), { nginx: 'active', 'WEBPOS-REDIRECT.service': 'active' })
  t.services.failNext.set('WEBPOS-REDIRECT.service', 1)
  await t.services.restart('WEBPOS-REDIRECT.service')
  assert.equal((await services())['WEBPOS-REDIRECT.service'], 'failed')
  await t.services.restart('WEBPOS-REDIRECT.service')
  assert.equal((await call('GET', '/api/deployments/999/services')).statusCode, 404)
  assert.equal(all.deployment.user, 'ram')
})

test('lists refs, services and environments', async () => {
  const refs = (await call('GET', '/api/refs/backend/WEBPOSREDIRECT?refresh=1')).json()
  assert.equal(refs.fetchError, null)
  assert.ok(refs.branches.includes('preReleaseVariantBE') && !refs.branches.includes('HEAD'))
  assert.ok(refs.tags.includes('-v0.2.0'))
  assert.deepEqual((await call('GET', '/api/folders/backend')).json(), ['WEBPOSREDIRECT'])
  assert.equal((await call('GET', '/api/refs/backend/..%2Forigin')).statusCode, 400)
  assert.equal((await call('POST', '/api/services/ssh.service/restart')).statusCode, 400)
  const env = (await call('GET', '/api/environments')).json()
  assert.equal(env.length, 4)
  assert.equal(env[0].backend, null) // folder missing in this sandbox
  assert.equal(env[2].backendService.state, 'active')
})

test('adds, validates, edits and deletes sites', async () => {
  const { id: _id, ...base } = t.store.sites[2]!
  assert.equal((await call('POST', '/api/sites', base)).statusCode, 400)
  const made = await call('POST', '/api/sites', { ...base, domain: 'New.himshang.com.np', backendService: 'WEBNEW' })
  assert.equal(made.json().domain, 'new.himshang.com.np')
  assert.equal(made.json().backendService, 'WEBNEW.service')
  assert.equal((await call('PUT', `/api/sites/${made.json().id}`, { ...base, domain: 'x.himshang.com.np', backendFolder: '../x' })).statusCode, 400)
  assert.equal((await call('DELETE', `/api/sites/${made.json().id}`)).statusCode, 200)
  assert.equal(t.store.sites.length, 4)
})

test('changing a password ends existing sessions', async () => {
  t.store.saveUsers({ ram: await hashPassword('another-password') })
  assert.equal((await call('GET', '/api/state')).statusCode, 401)
})
