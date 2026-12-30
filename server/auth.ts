import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Store, User } from './store.ts'

const derive = promisify(scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>
const DAY = 86_400_000
export const SESSION_DAYS = 7

export const isUsername = (s: string) => /^[a-z0-9][a-z0-9._-]{1,31}$/.test(s)

export async function hashPassword(password: string): Promise<User> {
  const salt = randomBytes(16).toString('hex')
  return { salt, hash: (await derive(password, salt, 64)).toString('hex') }
}

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b)

export class Auth {
  private store: Store
  private secret: string
  private failures = new Map<string, { count: number; until: number }>()

  constructor(store: Store) {
    this.store = store
    const file = join(store.dir, 'secret')
    try {
      writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    this.secret = readFileSync(file, 'utf8').trim()
    if (this.secret.length < 32) throw new Error(`${file} is damaged. Delete it to create a new one.`)
  }

  /** Ten wrong passwords from one address block it for ten minutes. */
  blocked(ip: string): boolean {
    const f = this.failures.get(ip)
    if (f && f.until < Date.now()) this.failures.delete(ip)
    return (this.failures.get(ip)?.count ?? 0) >= 10
  }

  async login(ip: string, name: string, password: string): Promise<string | null> {
    // Counted before the slow check, so parallel guesses cannot slip past the limit.
    const count = (this.failures.get(ip)?.count ?? 0) + 1
    this.failures.set(ip, { count, until: Date.now() + 10 * 60_000 })
    const users = this.store.users()
    const user = Object.hasOwn(users, name) ? users[name]! : null
    // Unknown names take just as long, so names cannot be guessed by timing.
    const hash = await derive(password, user?.salt ?? 'none', 64)
    if (!user || !same(hash, Buffer.from(user.hash, 'hex'))) return null
    this.failures.delete(ip)
    const exp = Date.now() + SESSION_DAYS * DAY
    return `${name}:${exp}:${this.sign(name, exp, user)}`
  }

  /** Changing a password or removing a user ends their sessions, because the hash is part of the signature. */
  user(token: string | undefined): string | null {
    const [name = '', exp = '', sig = ''] = (token ?? '').split(':')
    const users = this.store.users()
    if (!Object.hasOwn(users, name) || !(Number(exp) > Date.now())) return null
    return same(Buffer.from(sig), Buffer.from(this.sign(name, Number(exp), users[name]!))) ? name : null
  }

  private sign(name: string, exp: number, user: User) {
    return createHmac('sha256', this.secret).update(`${name}:${exp}:${user.hash}`).digest('hex')
  }
}
