import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SITES as sites } from '../shared/default-sites.ts'
import { buildManualPlan, buildSmartPlan, checkSite, isBranch, isFolder, isService, isTag, parseBranchTag, parseMessage } from '../shared/plan.ts'
import type { Scope } from '../shared/types.ts'

const msg = (fe: string, be: string, domain: string) =>
  `${fe}\n${be}\nPlease update the above channel in: ${domain}`
const smart = (message: string, scope: Scope = 'both', siteId?: string) => buildSmartPlan({ message, scope, siteId }, sites)

test('resolves all four default sites', () => {
  for (const [domain, prefix, backend, frontend, lb, fix] of [
    ['variantqa.himshang.com.np', 'pos', 'WEBPOSVARIANTQA', 'WEBPOSVARIANTQAFRONT', 'WEBPOSLOADONE', false],
    ['variantqa.himshang.com.np', 'preAccountX', 'WEBACCOUNTVARIANTQA', 'WEBACCOUNTVARIANTQAFRONT', 'WEBACCOUNTLOADONE', true],
    ['webredirect.himshang.com.np', 'pos', 'WEBPOSREDIRECT', 'WEBPOSREDIRECTFRONT', undefined, false],
    ['webredirect.himshang.com.np', 'ACCOUNT', 'WEBACCOUNTREDIRECT', 'WEBACCOUNTREDIRECTFRONT', undefined, true],
  ] as const) {
    const { plan, errors } = smart(msg(`frontend: ${prefix}FE-v0.2.0`, `backend: ${prefix}BE-v0.1.0`, domain))
    assert.deepEqual(errors, [])
    assert.equal(plan!.backend!.folder, backend)
    assert.equal(plan!.frontend!.folder, frontend)
    assert.equal(plan!.frontend!.fixIndex, fix)
    assert.equal(plan!.lb?.folder, lb)
    if (lb) assert.equal(plan!.lb!.tag, `${prefix}BE-v0.1.0`)
    assert.equal(plan!.services[0], 'nginx')
  }
})

test('splits branch and tag, keeping the full tag', () => {
  assert.deepEqual(parseBranchTag('preReleaseVariantBE-v0.13.0'), { branch: 'preReleaseVariantBE', tag: 'preReleaseVariantBE-v0.13.0' })
  assert.deepEqual(parseBranchTag('main'), { branch: 'main', tag: null })
  assert.deepEqual(parseBranchTag('a-v1-b-v2.0'), { branch: 'a-v1-b', tag: 'a-v1-b-v2.0' })
})

test('reads any letter case, spacing and CRLF, and ignores bare versions', () => {
  const p = parseMessage('FRONTEND : feX-v0.2.0 3.113.297\r\n  BackEnd:\tbeY 3.1.0\r\nin VARIANTQA.HIMSHANG.COM.NP.', sites)
  assert.deepEqual(p.frontend, { branch: 'feX', tag: 'feX-v0.2.0' })
  assert.deepEqual(p.backend, { branch: 'beY', tag: null })
  assert.equal(p.domain, 'variantqa.himshang.com.np')
})

test('an empty frontend line does not swallow the backend line', () => {
  const r = smart(msg('frontend:', 'backend: be-v1.0.0', 'variantqa.himshang.com.np'))
  assert.equal(r.parsed.frontend, null)
  assert.match(r.errors.join(), /No "frontend:" line/)
})

test('frontend-only account message goes to the account site', () => {
  const r = smart('frontend: preAccountFE-v0.2.0\nin webredirect.himshang.com.np', 'frontend')
  assert.equal(r.plan!.frontend!.folder, 'WEBACCOUNTREDIRECTFRONT')
  assert.equal(r.plan!.backend, null)
  assert.deepEqual(r.plan!.services, ['nginx'])
})

test('a version without a branch name is explained', () => {
  const r = smart('backend: -v0.2.0\nin variantqa.himshang.com.np', 'backend')
  assert.equal(r.plan, null)
  assert.match(r.errors.join(), /no branch name/)
})

test('unknown and look-alike domains are blocked', () => {
  for (const d of ['other.himshang.com.np', 'newvariantqa.himshang.com.np', 'variantqa.himshang.com.np.evil.com']) {
    const r = smart(msg('frontend: a', 'backend: b', d))
    assert.equal(r.plan, null, d)
    assert.match(r.errors.join(), /not set up/, d)
  }
  assert.match(smart('frontend: a\nbackend: b').errors.join(), /No domain/)
})

test('warns when two configured domains are mentioned', () => {
  const r = smart(msg('frontend: a', 'backend: b', 'variantqa.himshang.com.np, webredirect.himshang.com.np'))
  assert.equal(r.warnings.length, 1)
})

test('profile override stays inside the domain', () => {
  const m = msg('frontend: a', 'backend: b', 'variantqa.himshang.com.np')
  assert.equal(smart(m, 'both', 'variantqa-account').plan!.backend!.folder, 'WEBACCOUNTVARIANTQA')
  assert.equal(smart(m, 'both', 'webredirect').plan!.backend!.folder, 'WEBPOSVARIANTQA')
})

test('manual plans pick up load-balance copies, index fix and dash tags', () => {
  const t = { folder: 'WEBACCOUNTVARIANTQA', branch: 'b', tag: '-v0.2.0', service: 'WEBACCOUNTVARIANTQA.service' }
  const r = buildManualPlan({
    scope: 'both', backend: t, lb: { ...t, folder: 'IGNORED', service: 'WEBACCOUNTLOADONE.service' },
    frontend: { folder: 'WEBACCOUNTREDIRECTFRONT', branch: 'f', tag: '' },
  }, sites)
  assert.deepEqual(r.errors, [])
  assert.equal(r.plan!.lb!.folder, 'WEBACCOUNTLOADONE')
  assert.equal(r.plan!.backend!.tag, '-v0.2.0')
  assert.equal(r.plan!.frontend!.fixIndex, true)
  assert.equal(r.plan!.frontend!.tag, null)
})

test('rejects unsafe names', () => {
  for (const s of ['..', '../etc', 'a/b', '-x', '.git', 'a b', 'a;b', 'a..b', '']) assert.equal(isFolder(s), false, s)
  for (const s of ['-b', 'a..b', 'a b', '$(x)', '/a', 'a/', 'x.lock', '']) assert.equal(isBranch(s), false, s)
  assert.equal(isTag('-v0.2.0'), true)
  for (const s of ['ssh.service', 'WEBX', 'WEB X.service', 'nginx.service', 'WEB;x.service']) assert.equal(isService(s), false, s)
})

test('site form catches duplicates and half-filled load balance', () => {
  const { id: _id, ...row } = sites[0]!
  assert.ok(checkSite(row, sites).match)
  assert.deepEqual(checkSite(row, sites.slice(1)), {})
  assert.ok(checkSite({ ...row, lbService: '' }, []).lbService)
})
