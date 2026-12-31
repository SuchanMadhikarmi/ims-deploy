import { rmSync } from 'node:fs'
import { buildApp } from './app.ts'
import { hashPassword } from './auth.ts'
import { config } from './config.ts'
import { Deployer } from './deploy.ts'
import { Store } from './store.ts'
import { System } from './system.ts'

let sys: System
let store: Store
if (config.demo) {
  const { createSandbox, FakeServices } = await import('./demo.ts')
  rmSync(config.demoRoot, { recursive: true, force: true })
  process.env.IMS_HELPER_CONF = createSandbox(config.demoRoot).conf
  const services = new FakeServices(500)
  services.failNext.set('WEBACCOUNT-REDIRECT.service', 1)
  sys = new System({ ...config, services, timing: { stepDelay: 450, staysUp: 800 } })
  store = new Store(config.dataDir)
  store.saveUsers({ demo: { ...(await hashPassword('demo')), role: 'admin' }, asha: { ...(await hashPassword('demo')), role: 'qa' } })
} else {
  sys = new System(config)
  store = new Store(config.dataDir)
}
const deployer = new Deployer(store, sys)
await deployer.recover()
await buildApp(store, sys, deployer).listen({ host: config.host, port: config.port })
console.log(`IMS Deploy is running on http://${config.host}:${config.port}${config.demo ? ' (demo: sign in as demo / demo)' : ''}`)
if (!config.demo && !Object.keys(store.users()).length) console.log('There are no users yet. Run: ./deploy/add-user.sh')
