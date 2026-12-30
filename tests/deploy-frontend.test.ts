import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setup } from './setup.ts'
import { git, release } from '../server/demo.ts'
import { Deployer } from '../server/deploy.ts'
import { patchBaseHref, readBaseHref } from '../shared/base-href.ts'

const SITE = 'webredirect.himshang.com.np'
const FOLDER = 'WEBACCOUNTREDIRECTFRONT'
const t = setup([FOLDER])
const index = () => t.file('frontend', FOLDER, 'index.html')
const path = (n: string) => join(t.box.frontend, FOLDER, n)
const deploy = (ref: string) => t.start(t.plan('frontend', null, ref, SITE))

test('replaces the new <base href> with the saved one', async () => {
  const d = await deploy('preReleaseWebAccount-v0.8.0')
  assert.equal(d.status, 'success', d.summary!)
  assert.match(index(), /<base href="\/account\/">/)
  assert.match(index(), /preReleaseWebAccount v0\.8\.0/)
  assert.deepEqual(t.services.restarts, ['nginx'])
  assert.equal(existsSync(path('.git/ims-index-backup.html')), false)
})

test('works when already up to date', async () => {
  for (let i = 0; i < 2; i++) assert.equal((await deploy('preReleaseWebAccount')).status, 'success')
  assert.match(index(), /<base href="\/account\/">[\s\S]*v0\.9\.2/)
})

test('a release without index.html restores the live one', async () => {
  const before = index()
  const head = (await t.sys.info('frontend', FOLDER)).sha
  const d = await deploy('preReleaseWebAccount-v0.9.1')
  assert.equal(d.status, 'paused')
  assert.deepEqual(d.choices, ['retry', 'stop'])
  assert.equal(index(), before)
  assert.ok(d.steps[1]!.notes.includes('Previous version restored'))
  assert.match(d.steps[1]!.error!, /has no index\.html/)
  // The other files are back on the old version too, so the page still finds them.
  assert.equal(d.steps[1]!.after!.sha, head)
  assert.equal((await t.sys.info('frontend', FOLDER)).sha, head)
  assert.equal(git(join(t.box.frontend, FOLDER), 'diff', '--name-only', 'HEAD'), 'index.html')
  t.deployer.decision(d.id, 'stop', 'tester')
  assert.equal((await t.settle(d.id)).status, 'failed')
  assert.equal((await deploy('preReleaseWebAccount-v0.9.2')).status, 'success')
})

test('adds the tag when the new version has none', async () => {
  release(t.box.work.frontend, 'preReleaseWebAccount', 'preReleaseWebAccount-v1.0.0', { 'index.html': '<html><head lang="en"><title>x</title></head></html>\n' }, 'No base')
  assert.equal((await deploy('preReleaseWebAccount-v1.0.0')).status, 'success')
  assert.match(index(), /<head lang="en">\n  <base href="\/account\/">/)
})

test('without a <base href> nothing is touched', async () => {
  const before = index()
  writeFileSync(path('index.html'), '<html><head></head></html>')
  const d = await deploy('preReleaseWebAccount-v0.9.2')
  assert.equal(d.status, 'failed')
  assert.match(d.summary!, /Nothing was changed/)
  assert.equal(index(), '<html><head></head></html>')
  writeFileSync(path('index.html'), before)
})

test('after a crash, the backup is restored and the run is marked interrupted', async () => {
  const before = index()
  const d = await deploy('preReleaseWebAccount-v0.9.2')
  assert.equal((await t.sys.helper(['index-backup', 'frontend', FOLDER])).code, 0)
  const live = index()
  rmSync(path('index.html'))
  const stored = t.store.get(d.id)!
  stored.status = 'running'
  stored.steps[1]!.state = 'running'
  t.store.save(stored)
  await new Deployer(t.store, t.sys).recover()
  const after = t.store.get(d.id)!
  assert.equal(after.status, 'interrupted')
  assert.match(after.summary!, /Previous version restored/)
  assert.equal(index(), live)
  assert.notEqual(live, before)
})

test('base href helpers handle quotes, attributes and special characters', () => {
  assert.equal(readBaseHref(`<BASE target="_top" href='/x/'>`), '/x/')
  assert.equal(readBaseHref('<base href="">'), null)
  assert.equal(readBaseHref('<basefont href="/no/">'), null)
  assert.equal(readBaseHref(patchBaseHref('<head><base href="/" /></head>', "/a$&$1'b/")), "/a$&$1'b/")
  assert.throws(() => patchBaseHref('<p>', '/'), /no <head>/)
})
