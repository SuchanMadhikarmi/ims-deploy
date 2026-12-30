import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Decision, Environment, ManualInput, Plan, RepoKind, Scope, Site } from '../shared/types.ts'
import { buildManualPlan, buildSmartPlan, checkSite, isFolder, isService, withServiceSuffix } from '../shared/plan.ts'
import { readBaseHref } from '../shared/base-href.ts'
import { Auth, SESSION_DAYS } from './auth.ts'
import { config } from './config.ts'
import { Busy, type Deployer } from './deploy.ts'
import type { Store } from './store.ts'
import type { System } from './system.ts'

declare module 'fastify' {
  interface FastifyRequest {
    user: string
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

export function buildApp(store: Store, sys: System, deployer: Deployer): FastifyInstance {
  const auth = new Auth(store)
  const app = Fastify({ trustProxy: '127.0.0.1', bodyLimit: 100_000 })
  app.register(cookie)
  app.decorateRequest('user', '')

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
    if (path === '/api/login') return
    const user = auth.user(req.cookies.session)
    if (!user) throw new HttpError(401, 'Sign in to continue.')
    req.user = user
  })

  // ---- session ---------------------------------------------------------------
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: config.secureCookie }

  app.post('/api/login', async (req, reply) => {
    if (auth.blocked(req.ip)) throw new HttpError(429, 'Too many attempts. Try again in 10 minutes.')
    const body = obj(req.body)
    const name = str(body.username).toLowerCase()
    const token = await auth.login(req.ip, name, typeof body.password === 'string' ? body.password.slice(0, 500) : '')
    if (!token) throw new HttpError(401, 'Wrong username or password.')
    if (config.secureCookie && req.headers['x-forwarded-proto'] === 'http')
      throw bad('This page was opened over http, so signing in cannot work. Use https, or set COOKIE_SECURE=0 in /etc/ims-deploy.conf.')
    reply.setCookie('session', token, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400 })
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
      user: req.user,
      hostname: config.hostname,
      demo: config.demo,
      nginx: (await sys.services.show('nginx')).state,
      active: d && { id: d.id, user: d.user, status: d.status, domain: d.plan.domain },
    }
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
  app.post('/api/sites', async (req) => {
    const site: Site = { id: randomBytes(6).toString('hex'), ...readSite(req.body, store.sites) }
    store.saveSites([...store.sites, site])
    return site
  })
  app.put<{ Params: { id: string } }>('/api/sites/:id', async (req) => {
    const { id } = req.params
    if (!store.sites.some((s) => s.id === id)) throw new HttpError(404, 'This site no longer exists.')
    const site: Site = { id, ...readSite(req.body, store.sites.filter((s) => s.id !== id)) }
    store.saveSites(store.sites.map((s) => (s.id === id ? site : s)))
    return site
  })
  app.delete<{ Params: { id: string } }>('/api/sites/:id', async (req) => {
    if (store.sites.length === 1) throw bad('Keep at least one site.')
    store.saveSites(store.sites.filter((s) => s.id !== req.params.id))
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
  app.post<{ Params: { name: string } }>('/api/services/:name/restart', (req) => {
    const name = serviceName(req.params.name)
    console.log(`${req.user} is restarting ${name}`)
    return deployer.restartService(name)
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
    return { id: deployer.start({ user: req.user, mode: b.mode === 'smart' ? 'smart' : 'manual', message, plan: result.plan }).id }
  })

  app.post<{ Params: { id: string } }>('/api/deployments/:id/decision', async (req) => {
    const choice = obj(req.body).choice as Decision
    if (!['retry', 'continue', 'stop'].includes(choice)) throw bad('Unknown choice.')
    deployer.decision(Number(req.params.id), choice, req.user)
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
