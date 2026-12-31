import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup } from './setup.ts'
import { hashPassword } from '../server/auth.ts'
import { buildApp } from '../server/app.ts'
import { Mailer, zoho, zohoError, type Mail } from '../server/mail.ts'
import type { Activity, EmailSettings, Person } from '../shared/types.ts'

const t = setup(['WEBPOSREDIRECT', 'WEBPOSREDIRECTFRONT'])
const sent: Mail[] = []
let refuse = ''
const mailer = new Mailer(t.store, async (_s, mail) => {
  if (refuse) throw new Error(refuse)
  sent.push(mail)
})
t.deployer.onProblem = (d, step) => mailer.deployment(d, step)
const user = async (role: 'admin' | 'qa', email?: string) => ({ ...(await hashPassword('right-password')), role, email })
t.store.saveUsers({
  devops: await user('admin', 'devops@example.com'), sita: await user('qa', 'sita@example.com'),
  hari: await user('qa', 'hari@example.com'), gita: await user('qa'),
})
const app = buildApp(t.store, t.sys, t.deployer, mailer)
let nextIp = 1
const send = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, session = '', ip = `10.0.0.${nextIp++}`) => {
  const r = await app.inject({ method, url, headers: { 'x-ims-deploy': '1' }, cookies: { session }, remoteAddress: ip, ...(payload && { payload }) })
  return { code: r.statusCode, body: r.json(), session: r.cookies[0]?.value ?? '' }
}
const signIn = (username: string, password = 'right-password') => send('POST', '/api/login', { username, password })
const admin = (await signIn('devops')).session
const forgot = (name: string) => send('POST', '/api/forgot', { name })
const tokenIn = (mail: Mail) => mail.button!.url.split('#')[1]!
const person = async (name: string) => ((await send('GET', '/api/users', undefined, admin)).body as Person[]).find((p) => p.name === name)!
const settings = { from: 'deploy@example.com', alerts: ['Team@example.com'], appUrl: 'https://deploy.example.com/some/page', key: 'Zoho-enczapikey abcdefghijklmnopqrstuvwxyz0123456789==' }

test('without email settings, resets point to DevOps and deployments are unaffected', async () => {
  assert.match((await forgot('sita')).body.error, /not set up/)
  assert.equal((await send('POST', '/api/email/test', {}, admin)).code, 502)
})

test('only DevOps can change email settings, and the key is never sent back', async () => {
  const sita = (await signIn('sita')).session
  for (const [m, u] of [['GET', '/api/email'], ['PUT', '/api/email'], ['POST', '/api/email/test'], ['PUT', '/api/users/devops/email'], ['POST', '/api/users/sita/unlock']] as const)
    assert.equal((await send(m, u, m === 'GET' ? undefined : {}, sita)).code, 403, u)
  for (const wrong of [{ from: 'x' }, { alerts: [] }, { alerts: ['a@b'] }, { appUrl: 'javascript:alert(1)' }, { appUrl: '' }, { key: 'short' }, { key: `abcdefghijklmnopqrstuvwxyz\r\nx: y` }, { key: '' }])
    assert.equal((await send('PUT', '/api/email', { ...settings, ...wrong }, admin)).code, 400, JSON.stringify(wrong))
  assert.equal((await send('PUT', '/api/email', settings, admin)).code, 200)
  const shown = (await send('GET', '/api/email', undefined, admin)).body as EmailSettings
  assert.deepEqual(shown, { from: 'deploy@example.com', alerts: ['team@example.com'], appUrl: 'https://deploy.example.com', hasKey: true })
  assert.equal((await send('PUT', '/api/email', { ...settings, key: '' }, admin)).code, 200) // keeps the stored key
  assert.equal(mailer.settings()!.key, 'abcdefghijklmnopqrstuvwxyz0123456789==')
  assert.equal((await send('POST', '/api/email/test', {}, admin)).code, 200)
  assert.deepEqual(sent.pop()!.to, ['team@example.com'])
  refuse = 'Zoho refused the email: Invalid API Token found'
  assert.equal((await send('POST', '/api/email/test', {}, admin)).body.error, refuse)
  refuse = ''
})

test('a reset link works once, ends old sessions, and only for the right account', async () => {
  const old = (await signIn('sita')).session
  assert.equal((await forgot('SITA@example.com')).code, 200)
  const mail = sent.pop()!
  assert.deepEqual(mail.to, ['sita@example.com'])
  assert.match(mail.button!.url, /^https:\/\/deploy\.example\.com\/reset#/)
  const token = tokenIn(mail)
  const reset = (tok: string, next = 'brand-new-password') => send('POST', '/api/reset', { token: tok, next })
  assert.equal((await reset(token, 'short')).code, 400)
  const forged = Buffer.from(Buffer.from(token, 'base64url').toString().replace('sita', 'devops')).toString('base64url')
  for (const tok of [forged, '', 'x', old]) assert.equal((await reset(tok)).code, 400)
  assert.equal((await send('GET', '/api/state', undefined, Buffer.from(token, 'base64url').toString())).code, 401) // not usable as a session
  assert.deepEqual((await Promise.all([reset(token), reset(token)])).map((r) => r.code).sort(), [200, 400])
  assert.match((await reset(token)).body.error, /already used/)
  assert.equal((await send('GET', '/api/state', undefined, old)).code, 401)
  assert.equal((await signIn('sita', 'brand-new-password')).code, 200)
  assert.equal((await person('sita')).role, 'qa')
  assert.equal((await person('sita')).email, 'sita@example.com')
})

test('a reset link expires after 30 minutes', async (ctx) => {
  await forgot('sita')
  const token = tokenIn(sent.pop()!)
  ctx.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31 * 60_000 })
  assert.match((await send('POST', '/api/reset', { token, next: 'brand-new-password-2' })).body.error, /expired/)
})

test('unknown people and people without an address get the same answer, and no email', async () => {
  const known = await forgot('hari')
  assert.equal(sent.splice(0).length, 1)
  for (const name of ['nobody', 'nobody@example.com', 'gita', '__proto__']) assert.deepEqual([(await forgot(name)).body, 200], [known.body, known.code], name)
  assert.equal(sent.length, 0)
})

test('five wrong passwords lock the account, even for the right password, until it is reset by email', async () => {
  for (let i = 1; i <= 4; i++) assert.equal((await signIn('hari', 'wrong')).body.error, 'Wrong username or password.')
  assert.match((await signIn('hari', 'wrong')).body.error, /now locked for 30 minutes/)
  assert.equal((await signIn('hari')).code, 423)
  assert.ok((await person('hari')).lockedUntil! > Date.now())
  assert.equal((await signIn('devops')).code, 200)
  await forgot('hari')
  assert.equal((await send('POST', '/api/reset', { token: tokenIn(sent.pop()!), next: 'hari-new-password' })).code, 200)
  assert.equal((await signIn('hari', 'hari-new-password')).code, 200)
  // An unknown name locks the same way, so the answers do not tell which names exist.
  for (let i = 1; i <= 5; i++) await signIn('ghost', 'wrong')
  assert.equal((await signIn('ghost')).code, 423)
})

test('guessing many passwords at once does not get past the lock', async () => {
  const codes = (await Promise.all(Array.from({ length: 12 }, (_, i) => signIn('gita', `wrong-${i}`)))).map((r) => r.code)
  assert.equal(codes.filter((c) => c === 401).length, 5)
  assert.equal(codes.filter((c) => c === 423).length, 7)
  assert.equal((await send('POST', '/api/users/gita/unlock', {}, admin)).code, 200)
  assert.equal((await signIn('gita')).code, 200)
})

test('a fourth reset email within an hour locks the account, sent links still work, and time ends the lock', async (ctx) => {
  t.store.saveUsers({ ...t.store.users(), ram: await user('qa', 'ram@example.com') })
  sent.length = 0
  for (let i = 1; i <= 3; i++) assert.equal((await forgot('ram')).code, 200)
  assert.equal((await forgot('ram@example.com')).code, 423)
  assert.equal((await forgot('ram')).code, 423)
  assert.equal((await signIn('ram')).code, 423)
  assert.equal(sent.length, 3)
  const start = Date.now()
  ctx.mock.timers.enable({ apis: ['Date'], now: start + 61 * 60_000 })
  assert.equal((await signIn('ram')).code, 200)
  ctx.mock.timers.setTime(start)
  assert.equal((await send('POST', '/api/reset', { token: tokenIn(sent[1]!), next: 'ram-new-password' })).code, 200)
  assert.equal((await signIn('ram', 'ram-new-password')).code, 200)
})

test('two people cannot have the same email address, and changing one ends its reset links', async () => {
  const change = (name: string, email: string) => send('PUT', `/api/users/${name}/email`, { email }, admin)
  assert.match((await change('gita', 'sita@example.com')).body.error, /sita already uses/)
  assert.equal((await change('gita', 'not an address')).code, 400)
  await change('gita', 'gita@example.com')
  await forgot('gita')
  await change('gita', 'other@example.com')
  assert.equal((await send('POST', '/api/reset', { token: tokenIn(sent.pop()!), next: 'gita-new-password' })).code, 400)
})

const DOMAIN = 'webredirect.himshang.com.np'
test('DevOps is told once when a deployment needs a decision, and how it ended', async () => {
  sent.length = 0
  t.services.failNext.set('WEBPOS-REDIRECT.service', 2)
  let d = await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, DOMAIN))
  assert.equal(d.status, 'paused')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0]!.to, ['team@example.com'])
  assert.match(sent[0]!.subject, /^Deployment #1 on webredirect\S+ needs a decision$/)
  const facts = Object.fromEntries(sent[0]!.facts!)
  assert.equal(facts['Started by'], 'tester')
  assert.equal(facts['Failed step'], 'Restart services')
  assert.match(facts.Error!, /WEBPOS-REDIRECT\.service/)
  assert.equal(sent[0]!.button!.url, 'https://deploy.example.com/deployments/1')
  t.deployer.decision(1, 'retry', 'tester')
  assert.equal((await t.settle(1)).status, 'paused')
  assert.equal(sent.length, 1) // same step failed again: no second email
  t.deployer.decision(1, 'retry', 'tester')
  d = await t.settle(1)
  assert.equal(d.status, 'success')
  assert.match(sent[1]!.subject, /recovered$/)
  assert.equal(sent.length, 2)
})

test('a check that fails is one email, a success is none, and a mail problem never disturbs a deployment', async () => {
  sent.length = 0
  assert.equal((await t.start(t.plan('backend', 'variantBEQA-v9.9.9', null, DOMAIN))).status, 'failed')
  assert.equal(sent.length, 1)
  assert.match(sent[0]!.subject, /failed$/)
  assert.equal((await t.start(t.plan('backend', 'variantBEQA-v0.1.0', null, DOMAIN))).status, 'success')
  assert.equal(sent.length, 1)
  refuse = 'Zoho could not be reached from this server.'
  assert.equal((await t.start(t.plan('backend', 'variantBEQA-v9.9.9', null, DOMAIN))).status, 'failed')
  refuse = ''
  const log = (await send('GET', '/api/activity', undefined, admin)).body as Activity[]
  assert.match(log[0]!.text, /^failed to send the email about deployment #4\. Zoho could not be reached/)
})

test('a manual restart that fails is reported, and a password in an error is not', async () => {
  sent.length = 0
  t.services.failNext.set('WEBPOS-REDIRECT.service', 1)
  await send('POST', '/api/services/WEBPOS-REDIRECT.service/restart', undefined, admin)
  assert.match(sent.pop()!.subject, /^WEBPOS-REDIRECT\.service did not restart/)
  const d = structuredClone(t.store.get(2)!)
  d.steps[0]!.error = "fatal: unable to access 'https://bob:hunter2@git.example.com/x.git/'"
  mailer.deployment(d)
  assert.ok(!JSON.stringify(sent[0]).includes('hunter2') && JSON.stringify(sent[0]).includes('git.example.com'))
})

test('the request to Zoho has the documented form, names are escaped, and refusals are explained', async (ctx) => {
  const calls: { url: string; init: RequestInit }[] = []
  let answers = [new Response('{}', { status: 201 })]
  ctx.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => (calls.push({ url, init }), answers.shift()!))
  const s = { key: 'KEY', from: 'deploy@example.com', alerts: [], appUrl: '' }
  const mail: Mail = { to: ['a@example.com'], subject: 'Hi', title: '<b>x</b>', text: [], facts: [['Error', '"<script>"']] }
  await zoho(s, mail)
  const body = JSON.parse(calls[0]!.init.body as string)
  assert.equal(new URL(calls[0]!.url).protocol, 'https:')
  assert.equal((calls[0]!.init.headers as Record<string, string>).authorization, 'Zoho-enczapikey KEY')
  assert.deepEqual(body.to, [{ email_address: { address: 'a@example.com' } }])
  assert.deepEqual([body.from.address, body.subject, body.track_clicks], ['deploy@example.com', 'Hi', false])
  assert.ok(!body.htmlbody.includes('<b>x') && !body.htmlbody.includes('<script>'))
  // Copied from Zoho's real answers.
  const denied = '{"error":{"code":"TM_4001","details":[{"code":"SERR_157","message":"Invalid API Token found"}],"message":"Access Denied"}}'
  answers = [new Response(denied, { status: 401 })]
  await assert.rejects(zoho(s, mail), /Zoho refused the email: Invalid API Token found/)
  assert.equal(calls.length, 2) // a refusal is not tried again
  assert.equal(zohoError(502, '<html>'), 'Zoho answered with an error (502).')
  assert.ok(!readFileSync(join(t.store.dir, 'activity.jsonl'), 'utf8').includes('abcdefghijklmnop'))
})
