// ./deploy/add-user.sh                 add a DevOps admin or change a password (add QA people in the browser)
// ./deploy/add-user.sh --remove NAME   remove a user
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { hashPassword, isUsername, MIN_PASSWORD } from './auth.ts'
import { config } from './config.ts'
import { Store } from './store.ts'

const store = new Store(config.dataDir)
const users = store.users()
const [flag, target] = process.argv.slice(2)

if (flag === '--remove') {
  if (!target || !Object.hasOwn(users, target)) fail(`No user named "${target ?? ''}".`)
  delete users[target!]
  store.saveUsers(users)
  store.record('server', 'team', `removed ${target} from the command line`, 'local')
  console.log(`Removed ${target}.`)
  process.exit()
}

let hidden = false
const output = new Writable({
  write(chunk, _enc, done) {
    if (!hidden) process.stdout.write(chunk)
    done()
  },
})
const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY })
const lines = rl[Symbol.asyncIterator]() // also works when the answers are piped in
const ask = async (q: string, secret = false) => {
  process.stdout.write(q)
  hidden = secret
  const a = String((await lines.next()).value ?? '')
  if (secret) process.stdout.write('\n')
  hidden = false
  return a
}

const name = (await ask('Username: ')).trim().toLowerCase()
if (!isUsername(name)) fail('Use 2 to 32 lowercase letters, numbers, dots, dashes or underscores.')
const password = await ask(`Password (at least ${MIN_PASSWORD} characters): `, true)
if (password.length < MIN_PASSWORD) fail('The password is too short.')
if ((await ask('Repeat password: ', true)) !== password) fail('The passwords do not match.')
rl.close()

const existed = Object.hasOwn(users, name)
const role = (existed ? users[name]!.role : undefined) ?? 'admin'
users[name] = { ...(existed && users[name]!), ...(await hashPassword(password)), role, mustChange: false }
store.saveUsers(users)
store.record('server', 'team', `${existed ? 'changed the password of' : 'added'} ${name} from the command line`, 'local')
console.log(existed ? `Changed the password for ${name}.` : `Added ${name} as a DevOps admin.`)

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}
