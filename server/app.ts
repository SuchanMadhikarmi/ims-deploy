import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isEmail, ROLE_NAME, type Decision, type EmailSettings, type Environment, type ManualInput, type Person, type Plan, type RepoKind, type Role, type Scope, type Site } from '../shared/types.ts'
import { buildManualPlan, buildSmartPlan, checkSite, isFolder, isService, withServiceSuffix } from '../shared/plan.ts'
import { readBaseHref } from '../shared/base-href.ts'
import { Auth, hashPassword, isUsername, MIN_PASSWORD, RESET_LIMIT, RESET_LOCK, RESET_MINUTES, SESSION_DAYS, temporaryPassword, WRONG_LIMIT, WRONG_LOCK, type Account } from './auth.ts'
import { config } from './config.ts'
import { Busy, type Deployer } from './deploy.ts'
import { Mailer } from './mail.ts'
import type { Store, User } from './store.ts'
import type { System } from './system.ts'

declare module 'fastify' {
  interface FastifyRequest {
    account: Account
  }
}

class HttpError extends Error {
  statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
  }
}
const bad = (message: string) => new HttpError(400, message)
const str = (v: unknown, max = 200): string => (typeof v === 'string' && v.length <= max ? v.trim() : '')
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

export function buildApp(store: Store, sys: System, deployer: Deployer, mailer = new Mailer(store)): FastifyInstance {
  const auth = new Auth(store)
  const app = Fastify({ trustProxy: '127.0.0.1', bodyLimit: 100_000 })
  app.register(cookie)
  app.decorateRequest('account')

  app.setErrorHandler((e: Error & { statusCode?: number }, _req, reply) => {
    const code = e instanceof Busy ? 409 : (e.statusCode ?? 500)
    if (code >= 500) console.error(e)
    reply.code(code).send({ error: e.message })
  })

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('X-Frame-Options', 'DENY').header('Referrer-Policy', 'same-origin')
    const path = req.url.split('?')[0]!
    if (!path.startsWith('/api/')) return
    reply.header('Cache-Control', 'no-store')
    // Other websites cannot send this header, so they cannot trigger actions with someone's cookie.
    if (req.method !== 'GET' && req.headers['x-ims-deploy'] !== '1') throw new HttpError(403, 'Missing request header.')
    if (['/api/login', '/api/forgot', '/api/reset'].includes(path)) return
    const account = auth.account(req.cookies.session)
    if (!account) throw new HttpError(401, 'Sign in to continue.')
    req.account = account
    // A temporary password is known to someone else, so it opens nothing but the page to replace it.
    if (account.mustChange && !['/api/state', '/api/password', '/api/logout'].includes(path))
      throw new HttpError(403, 'Choose your own password first.')
  })

  /** Only DevOps may change the setup. Checked here, whatever the page shows. */
  const adminOnly = {
    onRequest: async (req: FastifyRequest) => {
      if (req.account.role !== 'admin') throw new HttpError(403, 'Only DevOps can do this.')
    },
  }
  const record = (req: FastifyRequest, kind: Parameters<Store['record']>[1], text: string) =>
    store.record(req.account.name, kind, text, req.ip)

  // ---- session ---------------------------------------------------------------
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.secureCookie }

  /** Stops guessing, by address and by account. */
  const checkLimits = (ip: string, name: string) => {
    if (auth.blocked(ip)) throw new HttpError(429, 'Too many attempts. Try again in 10 minutes.')
    const until = auth.lockedUntil(name)
    if (until) throw new HttpError(423, `This account is locked. Try again in ${minutesUntil(until)}, or ask DevOps to unlock it.`)
  }
  const minutesUntil = (t: number) => {
    const n = Math.max(1, Math.ceil((t - Date.now()) / 60_000))
    return `${n} minute${n === 1 ? '' : 's'}`
  }
  const isReal = (name: string) => Object.hasOwn(store.users(), name)
  /** After a wrong password: says so when that was the last chance. */
  const wrong = (req: FastifyRequest, name: string, message: string) => {
    if (!auth.lockedUntil(name)) return message
    if (isReal(name)) store.record(name, 'signin', `was locked for ${WRONG_LOCK} minutes after ${WRONG_LIMIT} wrong passwords`, req.ip)
    return `${message} The account is now locked for ${WRONG_LOCK} minutes. A password reset by email unlocks it.`
  }
  const readPassword = (v: unknown): string => {
    if (typeof v !== 'string' || v.length < MIN_PASSWORD || v.length > 500) throw bad(`Use at least ${MIN_PASSWORD} characters.`)
    return v
  }

  app.post('/api/login', async (req, reply) => {
    const body = obj(req.body)
    const name = str(body.username).toLowerCase()
    checkLimits(req.ip, name)
    const token = await auth.login(req.ip, name, typeof body.password === 'string' ? body.password.slice(0, 500) : '')
    if (!token) {
      // Only real names are written down: people sometimes type their password into the wrong field.
      if (isReal(name)) store.record(name, 'signin', 'failed to sign in', req.ip)
      throw new HttpError(401, wrong(req, name, 'Wrong username or password.'))
    }
    if (config.secureCookie && req.headers['x-forwarded-proto'] === 'http')
      throw bad('This page was opened over http, so signing in cannot work. Use https, or set COOKIE_SECURE=0 in /etc/ims-deploy.conf.')
    reply.setCookie('session', token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400 })
    store.record(name, 'signin', 'signed in', req.ip)
    return { user: name }
  })
  app.post('/api/password', async (req, reply) => {
    const { name } = req.account
    const body = obj(req.body)
    const current = typeof body.current === 'string' ? body.current.slice(0, 500) : ''
    checkLimits(req.ip, name)
    if (!(await auth.login(req.ip, name, current))) throw bad(wrong(req, name, 'The current password is wrong.'))
    const next = readPassword(body.next)
    if (next === current) throw bad('Choose a password that differs from the current one.')
    const secret = await hashPassword(next)
    const users = store.users()
    if (!Object.hasOwn(users, name)) throw new HttpError(401, 'Sign in to continue.')
    const user: User = { ...users[name]!, ...secret, mustChange: false }
    store.saveUsers({ ...users, [name]: user })
    reply.setCookie('session', auth.token(name, user), { ...cookieOptions, maxAge: SESSION_DAYS * 86_400 })
    record(req, 'team', 'changed their password')
    return {}
  })
  /** Answers the same whether or not the account exists. */
  app.post('/api/forgot', async (req) => {
    if (!mailer.settings()) throw bad('Email is not set up yet. Ask DevOps to reset your password.')
    if (auth.blocked(req.ip)) throw new HttpError(429, 'Too many attempts. Try again in 10 minutes.')
    auth.count(req.ip)
    const typed = str(obj(req.body).name).toLowerCase()
    if (!typed) throw bad('Type your username or email address.')
    const users = store.users()
    const name = isReal(typed) ? typed : (Object.keys(users).find((n) => users[n]!.email === typed) ?? typed)
    const lockedBefore = auth.lockedUntil(name)
    if (!auth.mayReset(name)) {
      if (isReal(name) && auth.lockedUntil(name) !== lockedBefore)
        store.record(name, 'signin', `was locked for ${RESET_LOCK} minutes after asking for more than ${RESET_LIMIT} reset emails`, req.ip)
      throw new HttpError(423, `Too many reset requests. This account is locked for ${minutesUntil(auth.lockedUntil(name)!)}. The links already sent still work, or ask DevOps to unlock it.`)
    }
    const user = isReal(name) ? users[name]! : null
    if (user) store.record(name, 'signin', user.email ? 'asked for a password reset email' : 'asked for a password reset email, but has no email address', req.ip)
    if (user?.email) mailer.resetLink(name, user.email, auth.resetToken(name, user), RESET_MINUTES)
    return { minutes: RESET_MINUTES }
  })
  app.post('/api/reset', async (req) => {
    const body = obj(req.body)
    const token = str(body.token, 500)
    const expired = 'This link has expired or was already used. Ask for a new one.'
    if (auth.blocked(req.ip)) throw new HttpError(429, 'Too many attempts. Try again in 10 minutes.')
    if (!auth.resetName(token)) {
      auth.count(req.ip)
      throw bad(expired)
    }
    const secret = await hashPassword(readPassword(body.next))
    // Checked again: the link may have been used while the password was being hashed.
    const name = auth.resetName(token)
    if (!name) throw bad(expired)
    const users = store.users()
    store.saveUsers({ ...users, [name]: { ...users[name]!, ...secret, mustChange: false } })
    store.record(name, 'signin', 'chose a new password with the link from the email', req.ip)
    return { user: name }
  })
  app.post('/api/logout', async (_req, reply) => {
    reply.clearCookie('session', cookieOptions)
    return {}
  })

  /** Polled by every page: who am I, is something deploying, is nginx up. */
  app.get('/api/state', async (req) => {
    const d = deployer.active
    return {
      user: req.account.name,
      role: req.account.role,
      mustChange: req.account.mustChange,
      hostname: config.hostname,
      demo: config.demo,
      nginx: (await sys.services.show('nginx')).state,
      active: d && { id: d.id, user: d.user, status: d.status, domain: d.plan.domain },
    }
  })

  // ---- team ------------------------------------------------------------------
  app.get('/api/users', adminOnly, async (): Promise<Person[]> => {
    const seen = new Map<string, number>()
    for (const a of store.activity()) if (a.text === 'signed in' && !seen.has(a.user)) seen.set(a.user, a.t)
    const deployments = store.list()
    return Object.entries(store.users())
      .map(([name, u]) => ({
        name, role: u.role ?? 'admin', mustChange: u.mustChange === true,
        email: u.email ?? '', lockedUntil: auth.lockedUntil(name),
        lastSignIn: seen.get(name) ?? null, deployments: deployments.filter((d) => d.user === name).length,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })
  app.get('/api/activity', adminOnly, async () => store.activity().slice(0, 1000))

  const readRole = (v: unknown): Role => {
    if (v !== 'admin' && v !== 'qa') throw bad('Choose DevOps or QA.')
    return v
  }
  /** All users, after checking that `name` may be changed. Never yourself, so one admin always remains. */
  const usersToChange = (req: FastifyRequest, name: string) => {
    if (name === req.account.name) throw bad('You cannot do this to your own account. Ask another admin.')
    const users = store.users()
    if (!Object.hasOwn(users, name)) throw new HttpError(404, 'This person no longer has an account.')
    return users
  }
  /** Empty is allowed: that person cannot reset by email. */
  const readUserEmail = (v: unknown, name: string): string => {
    const email = str(v).toLowerCase()
    if (email && !isEmail(email)) throw bad('This email address does not look right.')
    const owner = Object.entries(store.users()).find(([n, u]) => n !== name && email && u.email === email)
    if (owner) throw bad(`${owner[0]} already uses this email address.`)
    return email
  }
  app.put<{ Params: { name: string } }>('/api/users/:name/email', adminOnly, async (req) => {
    const { name } = req.params
    if (!isReal(name)) throw new HttpError(404, 'This person no longer has an account.')
    const email = readUserEmail(obj(req.body).email, name)
    const users = store.users()
    store.saveUsers({ ...users, [name]: { ...users[name]!, email } })
    record(req, 'team', email ? `set the email address of ${name} to ${email}` : `removed the email address of ${name}`)
    return {}
  })
  app.post<{ Params: { name: string } }>('/api/users/:name/unlock', adminOnly, async (req) => {
    const { name } = req.params
    if (!isReal(name)) throw new HttpError(404, 'This person no longer has an account.')
    auth.unlock(name)
    record(req, 'team', `unlocked ${name}`)
    return {}
  })
  app.post('/api/users', adminOnly, async (req) => {
    const body = obj(req.body)
    const name = str(body.name).toLowerCase()
    const role = readRole(body.role)
    if (!isUsername(name)) throw bad('Use 2 to 32 lowercase letters, numbers, dots, dashes or underscores.')
    const password = temporaryPassword()
    const secret = await hashPassword(password)
    const email = readUserEmail(body.email, name)
    const users = store.users()
    if (Object.hasOwn(users, name)) throw bad(`${name} already has an account.`)
    store.saveUsers({ ...users, [name]: { ...secret, role, email, mustChange: true } })
    record(req, 'team', `added ${name} to ${ROLE_NAME[role]}`)
    return { password }
  })
  app.post<{ Params: { name: string } }>('/api/users/:name/reset', adminOnly, async (req) => {
    const { name } = req.params
    const password = temporaryPassword()
    const secret = await hashPassword(password)
    const users = usersToChange(req, name)
    users[name] = { ...users[name]!, ...secret, mustChange: true }
    store.saveUsers(users)
    record(req, 'team', `reset the password of ${name}`)
    return { password }
  })
  app.put<{ Params: { name: string } }>('/api/users/:name', adminOnly, async (req) => {
    const { name } = req.params
    const role = readRole(obj(req.body).role)
    const users = usersToChange(req, name)
    users[name] = { ...users[name]!, role }
    store.saveUsers(users)
    record(req, 'team', `moved ${name} to ${ROLE_NAME[role]}`)
    return {}
  })
  app.delete<{ Params: { name: string } }>('/api/users/:name', adminOnly, async (req) => {
    const { name } = req.params
    const users = usersToChange(req, name)
    delete users[name]
    store.saveUsers(users)
    record(req, 'team', `removed ${name}`)
    return {}
  })

  // ---- email -----------------------------------------------------------------
  app.get('/api/email', adminOnly, async (): Promise<EmailSettings> => {
    const s = mailer.settings()
    return { from: s?.from ?? '', alerts: s?.alerts ?? [], appUrl: s?.appUrl ?? '', hasKey: !!s?.key }
  })
  app.put('/api/email', adminOnly, async (req) => {
    const b = obj(req.body)
    const from = str(b.from).toLowerCase()
    if (!isEmail(from)) throw bad('The sender address does not look right.')
    const alerts = [...new Set((Array.isArray(b.alerts) ? b.alerts : []).map((a) => str(a).toLowerCase()).filter(Boolean))]
    const wrongOne = alerts.find((a) => !isEmail(a))
    if (wrongOne) throw bad(`"${wrongOne}" is not an email address.`)
    if (!alerts.length || alerts.length > 20) throw bad('Add between 1 and 20 addresses for failure emails.')
    const url = URL.parse(str(b.appUrl))
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw bad('The app address must start with https:// or http://.')
    // Zoho shows the key together with the word that goes in front of it, so both forms are accepted.
    const typed = str(b.key, 1000).replace(/^Zoho-enczapikey\s+/i, '')
    if (typed && !/^[\w+/=.-]{20,}$/.test(typed)) throw bad('This does not look like a Zoho API key.')
    const key = typed || mailer.settings()?.key
    if (!key) throw bad('Paste the Zoho API key.')
    mailer.save({ key, from, alerts, appUrl: url.origin })
    record(req, 'email', 'changed the email settings')
    return {}
  })
  app.post('/api/email/test', adminOnly, async (req) => {
    const to = mailer.settings()?.alerts ?? []
    try {
      await mailer.send({
        to, subject: 'Test email from IMS Deploy', title: 'Email works',
        text: [`${req.account.name} sent this test. Failed deployments will be reported to this address.`],
      })
    } catch (e) {
      throw new HttpError(502, (e as Error).message)
    }
    record(req, 'email', `sent a test email to ${to.join(', ')}`)
    return { to }
  })

  // ---- sites -----------------------------------------------------------------
  const readSite = (body: unknown, others: Site[]): Omit<Site, 'id'> => {
    const b = obj(body)
    const site = {
      domain: str(b.domain).toLowerCase(), match: str(b.match),
      backendFolder: str(b.backendFolder), backendService: withServiceSuffix(str(b.backendService)),
      frontendFolder: str(b.frontendFolder),
      lbFolder: str(b.lbFolder), lbService: withServiceSuffix(str(b.lbService)),
      fixIndex: b.fixIndex === true,
    }
    const problem = Object.entries(checkSite(site, others))[0]
    if (problem) throw bad(`${problem[0]}: ${problem[1]}`)
    return site
  }
  app.get('/api/sites', async () => store.sites)
  const siteName = (s: Site) => (s.match ? `${s.domain} (${s.match})` : s.domain)
  app.post('/api/sites', adminOnly, async (req) => {
    const site: Site = { id: randomBytes(6).toString('hex'), ...readSite(req.body, store.sites) }
    store.saveSites([...store.sites, site])
    record(req, 'site', `added the site ${siteName(site)}`)
    return site
  })
  app.put<{ Params: { id: string } }>('/api/sites/:id', adminOnly, async (req) => {
    const { id } = req.params
    if (!store.sites.some((s) => s.id === id)) throw new HttpError(404, 'This site no longer exists.')
    const site: Site = { id, ...readSite(req.body, store.sites.filter((s) => s.id !== id)) }
    store.saveSites(store.sites.map((s) => (s.id === id ? site : s)))
    record(req, 'site', `changed the site ${siteName(site)}`)
    return site
  })
  app.delete<{ Params: { id: string } }>('/api/sites/:id', adminOnly, async (req) => {
    const site = store.sites.find((s) => s.id === req.params.id)
    if (!site) throw new HttpError(404, 'This site no longer exists.')
    if (store.sites.length === 1) throw bad('Keep at least one site.')
    store.saveSites(store.sites.filter((s) => s !== site))
    record(req, 'site', `deleted the site ${siteName(site)}`)
    return {}
  })

  // ---- pickers and environments ----------------------------------------------
  const kindOf = (v: string): RepoKind => {
    if (v !== 'backend' && v !== 'frontend') throw bad('Unknown folder type.')
    return v
  }
  app.get<{ Params: { kind: string } }>('/api/folders/:kind', (req) => sys.folders(kindOf(req.params.kind)))
  app.get<{ Params: { kind: string; folder: string }; Querystring: { refresh?: string } }>(
    '/api/refs/:kind/:folder',
    async (req) => {
      if (!isFolder(req.params.folder)) throw bad('Invalid folder name.')
      // A fetch during a deployment could collide with git's own lock files.
      const refresh = req.query.refresh === '1' && !deployer.active
      try {
        return await sys.refs(kindOf(req.params.kind), req.params.folder, refresh)
      } catch (e) {
        throw bad((e as Error).message)
      }
    },
  )

  const serviceName = (v: string) => {
    if (!isService(v)) throw bad('Only nginx and WEB*.service are allowed.')
    return v
  }
  app.get('/api/services', () => sys.services.list())
  app.get<{ Params: { name: string } }>('/api/services/:name/logs', async (req) => ({
    lines: await sys.services.logs(serviceName(req.params.name), 200),
  }))
  app.post<{ Params: { name: string } }>('/api/services/:name/restart', adminOnly, async (req) => {
    const name = serviceName(req.params.name)
    const result = await deployer.restartService(name)
    if (!result.ok) mailer.restartFailed(name, req.account.name, `${result.info.state} (${result.info.sub})`)
    record(req, 'service', result.ok ? `restarted ${name}` : `restarted ${name}, but it did not come up properly`)
    return result
  })

  app.get('/api/environments', () => {
    const info = (kind: RepoKind, folder: string) => (folder ? sys.info(kind, folder).catch(() => null) : null)
    const service = (name: string) => (name ? sys.services.show(name) : null)
    return Promise.all(
      store.sites.map(async (site): Promise<Environment> => {
        const [backend, lb, frontend, baseHref, backendService, lbService] = await Promise.all([
          info('backend', site.backendFolder), info('backend', site.lbFolder), info('frontend', site.frontendFolder),
          site.fixIndex ? sys.readIndex(site.frontendFolder).then(readBaseHref, () => null) : null,
          service(site.backendService), service(site.lbService),
        ])
        return { site, backend, lb, frontend, baseHref, backendService, lbService }
      }),
    )
  })

  // ---- deployments -----------------------------------------------------------
  app.get('/api/deployments', async () => store.list())
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/deployments/:id', async (req) => {
    const d = deployer.get(Number(req.params.id))
    if (!d) throw new HttpError(404, 'This deployment does not exist.')
    const { log, ...deployment } = d
    return { deployment, log: log.slice(Math.max(0, Number(req.query.after) || 0)), now: Date.now() }
  })

  /** How the services of that site are doing now, which may differ from when the deployment ended. */
  app.get<{ Params: { id: string } }>('/api/deployments/:id/services', async (req) => {
    const d = deployer.get(Number(req.params.id))
    if (!d) throw new HttpError(404, 'This deployment does not exist.')
    const { backend, frontend, services } = d.plan
    const site = store.sites.find((s) => (backend ? s.backendFolder === backend.folder : s.frontendFolder === frontend?.folder))
    const names = new Set(['nginx', ...services, site?.backendService, site?.lbService].filter((n) => !!n))
    return Promise.all([...names].map((n) => sys.services.show(n!)))
  })

  app.post('/api/deployments', async (req) => {
    const b = obj(req.body)
    const scope = b.scope as Scope
    if (!['both', 'backend', 'frontend'].includes(scope)) throw bad('Unknown scope.')
    let result: { plan: Plan | null; errors: string[] }
    let message: string | null = null
    if (b.mode === 'smart') {
      message = str(b.message, 20_000)
      result = buildSmartPlan({ message, scope, siteId: str(b.siteId) || null }, store.sites)
    } else {
      const m = obj(b.manual)
      const target = (v: unknown) => {
        const t = obj(v)
        return { folder: str(t.folder), branch: str(t.branch), tag: str(t.tag) || null, service: withServiceSuffix(str(t.service)) }
      }
      const input: ManualInput = { scope, backend: target(m.backend), lb: target(m.lb), frontend: target(m.frontend) }
      result = buildManualPlan(input, store.sites)
    }
    if (!result.plan) throw bad(result.errors.join(' '))
    // The person confirmed a specific plan. If Sites changed since then, make them look again.
    if (JSON.stringify(result.plan) !== JSON.stringify(b.confirmed))
      throw new HttpError(409, 'The site settings changed since you opened this page. Reload and check the plan again.')
    const { plan } = result
    const { id } = deployer.start({ user: req.account.name, mode: b.mode === 'smart' ? 'smart' : 'manual', message, plan })
    const what = [plan.frontend, plan.backend].flatMap((t) => (t ? [t.tag ?? t.branch] : [])).join(' and ')
    record(req, 'deploy', `started deployment #${id} on ${plan.domain ?? 'this server'}: ${what}`)
    return { id }
  })

  app.post<{ Params: { id: string } }>('/api/deployments/:id/decision', async (req) => {
    const choice = obj(req.body).choice as Decision
    if (!['retry', 'continue', 'stop'].includes(choice)) throw bad('Unknown choice.')
    const id = Number(req.params.id)
    deployer.decision(id, choice, req.account.name)
    record(req, 'deploy', `chose ${{ retry: 'Retry', continue: 'Continue anyway', stop: 'Stop' }[choice]} on deployment #${id}`)
    return {}
  })

  // ---- the web page ----------------------------------------------------------
  if (existsSync(config.distDir)) {
    app.register(fastifyStatic, {
      root: config.distDir,
      setHeaders: (reply, path) => {
        reply.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
      },
      cacheControl: false,
    })
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && existsSync(join(config.distDir, 'index.html')))
      return reply.type('text/html').sendFile('index.html')
    return reply.code(404).send({ error: 'Not found.' })
  })
  return app
}
