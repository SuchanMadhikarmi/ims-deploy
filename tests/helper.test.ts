import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setup, HELPER } from './setup.ts'
import { run } from '../server/system.ts'

const F = 'WEBPOSREDIRECT'
const t = setup([F])
const help = (...args: string[]) => run([HELPER, ...args])
const refused = async (args: string[], why: RegExp) => {
  const r = await help(...args)
  assert.equal(r.code, 2, args.join(' '))
  assert.match(r.err, why)
}

test('refuses folders outside the base folder', async () => {
  mkdirSync(join(t.root, 'outside/.git'), { recursive: true })
  symlinkSync(join(t.root, 'outside'), join(t.box.backend, 'LINK'))
  mkdirSync(join(t.box.backend, 'PLAIN'))
  for (const f of ['..', '../origin', `${F}/../..`, '/etc', '.git', '-x', 'a b', 'x;id', '']) await refused(['info', 'backend', f], /Invalid folder/)
  await refused(['info', 'backend', 'LINK'], /outside/)
  await refused(['info', 'backend', 'PLAIN'], /Not a git repository/)
  await refused(['info', 'backend', 'MISSING'], /not found/)
  await refused(['info', 'other', F], /Expected/)
})

test('refuses unsafe refs', async () => {
  for (const r of ['--upload-pack=x', '-f', '$(id)', 'a b', 'a..b', 'a:b', '+a:b', '']) await refused(['checkout', 'backend', F, r], /Invalid/)
  await refused(['checkout-tag', 'backend', F, 'x;touch y'], /Invalid git ref/)
  assert.equal(existsSync('y'), false)
})

test('refuses other services and unknown actions', async () => {
  for (const s of ['ssh.service', 'WEBX', 'nginx.service', '--all', 'WEBX.service --now', '']) await refused(['restart', s], /not allowed/)
  await refused(['logs', 'nginx', '10;id'], /line count/)
  await refused(['gc', 'backend', F], /Unknown action/)
})

test('refuses an empty index.html and removal without a backup', async () => {
  const r = t.sys.info('backend', F)
  assert.equal((await r).branch, 'variantBEQA')
  await refused(['index-remove', 'backend', F], /not found/)
  assert.equal((await help('index-rollback', 'frontend', F)).code, 2)
})

test('a missing program gives an error, not a crash', async () => {
  assert.equal((await run(['/does/not/exist'])).code, 127)
})
