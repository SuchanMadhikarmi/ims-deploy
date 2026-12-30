import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const env = process.env
const demo = env.IMS_DEMO === '1'
const port = Number(env.PORT || 4100)
const demoRoot = join(root, '.demo', String(port))

export const config = {
  demo,
  demoRoot,
  hostname: hostname(),
  host: env.HOST || '127.0.0.1',
  port,
  distDir: join(root, 'dist'),
  dataDir: demo ? join(demoRoot, 'data') : resolve(env.DATA_DIR || join(root, 'data')),
  backendBase: demo ? join(demoRoot, 'backend') : env.BACKEND_BASE || homedir(),
  frontendBase: demo ? join(demoRoot, 'frontend') : env.FRONTEND_BASE || '/var/www/html',
  /** Set to 0 only when the app is opened over plain http. */
  secureCookie: !demo && env.COOKIE_SECURE !== '0',
  helper: demo
    ? [join(root, 'helper/ims-deploy-helper')]
    : ['sudo', '-n', '/usr/local/sbin/ims-deploy-helper'],
}
