import { appendFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { buildApp } from './app.ts'
import { hashPassword } from './auth.ts'
import { config } from './config.ts'
import { Deployer } from './deploy.ts'
import { Mailer } from './mail.ts'
import { Store } from './store.ts'
import { System } from './system.ts'

let sys: System
let store: Store
let mailer: Mailer
if (config.demo) {
  const { createSandbox, FakeServices } = await import('./demo.ts')
  rmSync(config.demoRoot, { recursive: true, force: true })
  process.env.IMS_HELPER_CONF = createSandbox(config.demoRoot).conf
  const services = new FakeServices(500)
  services.failNext.set('WEBACCOUNT-REDIRECT.service', 1)
  services.crashNext.set('WEBPOS-REDIRECT.service', 3500)
  sys = new System({ ...config, services, timing: { stepDelay: 450, staysUp: 800, watch: 6000 } })
  store = new Store(config.dataDir)
  store.saveUsers({ demo: { ...(await hashPassword('demo')), role: 'admin', email: 'demo@example.com' }, asha: { ...(await hashPassword('demo')), role: 'qa', email: 'asha@example.com' } })
  // Demo mode never sends anything. What it would send is in .demo/<port>/outbox.jsonl.
  mailer = new Mailer(store, async (_s, mail) => appendFileSync(join(config.demoRoot, 'outbox.jsonl'), `${JSON.stringify(mail)}\n`))
  mailer.save({ key: 'demo', from: 'deploy@example.com', alerts: ['devops@example.com'], appUrl: `http://127.0.0.1:${config.port}` })
} else {
  sys = new System(config)
  store = new Store(config.dataDir)
  mailer = new Mailer(store)
}
const deployer = new Deployer(store, sys)
deployer.onProblem = (d, step) => mailer.deployment(d, step)
await deployer.recover()
await buildApp(store, sys, deployer, mailer).listen({ host: config.host, port: config.port })
console.log(`IMS Deploy is running on http://${config.host}:${config.port}${config.demo ? ' (demo: sign in as demo / demo)' : ''}`)
if (!config.demo && !Object.keys(store.users()).length) console.log('There are no users yet. Run: ./deploy/add-user.sh')
