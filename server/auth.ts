import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Role } from '../shared/types.ts'
import type { Store, User } from './store.ts'

const derive = promisify(scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>
const MINUTE = 60_000
const DAY = 86_400_000
export const SESSION_DAYS = 7

/** Wrong passwords in a row before an account is locked, and for how many minutes. */
export const WRONG_LIMIT = 5
export const WRONG_LOCK = 30
/** Reset emails per hour. Asking for more locks the account too. */
export const RESET_LIMIT = 3
export const RESET_LOCK = 60
export const RESET_MINUTES = 30

export const isUsername = (s: string) => /^[a-z0-9][a-z0-9._-]{1,31}$/.test(s)

export const MIN_PASSWORD = 10

/** Easy to read out and type: no letters or digits that look alike. */
export function temporaryPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  const group = () => Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('')
  return `${group()}-${group()}-${group()}`
}

export async function hashPassword(password: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16).toString('hex')
  return { salt, hash: (await derive(password, salt, 64)).toString('hex') }
}

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b)

interface Guard {
  wrong: number[]
  resets: number[]
  until: number
  /** Locked for asking too many reset emails, so no more of those either. */
  byResets: boolean
}

export interface Account {
  name: string
  role: Role
  mustChange: boolean
}

export class Auth {
  private store: Store
  private secret: string
  private failures = new Map<string, { count: number; until: number }>()
  /** Kept in memory: a restart of the app forgets the locks. */
  private guards = new Map<string, Guard>()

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

  /** Thirty attempts from one address block it for ten minutes. An office often shares one address. */
  blocked(ip: string): boolean {
    const f = this.failures.get(ip)
    if (f && f.until < Date.now()) this.failures.delete(ip)
    return (this.failures.get(ip)?.count ?? 0) >= 30
  }

  /** An unusable entry for an unknown name behaves the same, so nothing tells which names exist.
   *  The password hash is part of the key: any new password also clears the lock. */
  private guard(name: string): Guard {
    const now = Date.now()
    for (const [k, g] of this.guards)
      if (g.until < now && ![...g.wrong, ...g.resets].some((t) => t > now - 60 * MINUTE)) this.guards.delete(k)
    const users = this.store.users()
    const key = `${name}:${Object.hasOwn(users, name) ? users[name]!.hash : ''}`
    const g = this.guards.get(key) ?? { wrong: [], resets: [], until: 0, byResets: false }
    this.guards.set(key, g)
    return g
  }
  /** When the lock on this account ends, or null. */
  lockedUntil(name: string): number | null {
    const { until } = this.guard(name)
    return until > Date.now() ? until : null
  }
  unlock(name: string) {
    Object.assign(this.guard(name), { wrong: [], resets: [], until: 0, byResets: false })
  }

  /** Counts a request for a reset email. False when there were too many. */
  mayReset(name: string): boolean {
    const g = this.guard(name)
    const now = Date.now()
    if (g.byResets && g.until > now) return false
    g.resets = [...g.resets.filter((t) => t > now - 60 * MINUTE), now]
    if (g.resets.length <= RESET_LIMIT) return true
    Object.assign(g, { resets: [], until: now + RESET_LOCK * MINUTE, byResets: true })
    return false
  }

  /** Counts a request from this address that needs no password. */
  count(ip: string) {
    this.failures.set(ip, { count: (this.failures.get(ip)?.count ?? 0) + 1, until: Date.now() + 10 * MINUTE })
  }

  /** The password hash is signed too, so the link works once: the new password makes it invalid. */
  resetToken(name: string, user: User): string {
    const exp = Date.now() + RESET_MINUTES * MINUTE
    return Buffer.from(`${name}:${exp}:${this.signReset(name, exp, user)}`).toString('base64url')
  }
  resetName(token: string): string | null {
    const [name = '', exp = '', sig = ''] = Buffer.from(token, 'base64url').toString().split(':')
    const users = this.store.users()
    if (!Object.hasOwn(users, name) || !(Number(exp) > Date.now())) return null
    return same(Buffer.from(sig), Buffer.from(this.signReset(name, Number(exp), users[name]!))) ? name : null
  }
  private signReset(name: string, exp: number, user: User) {
    return createHmac('sha256', this.secret).update(`reset:${name}:${exp}:${user.email ?? ''}:${user.hash}`).digest('hex')
  }

  /** Check `lockedUntil` first. */
  async login(ip: string, name: string, password: string): Promise<string | null> {
    // Counted before the slow check, so parallel guesses cannot slip past the limit.
    this.count(ip)
    const guard = this.guard(name)
    const now = Date.now()
    guard.wrong = [...guard.wrong.filter((t) => t > now - WRONG_LOCK * MINUTE), now]
    if (guard.wrong.length >= WRONG_LIMIT) Object.assign(guard, { until: now + WRONG_LOCK * MINUTE, byResets: false })
    const users = this.store.users()
    const user = Object.hasOwn(users, name) ? users[name]! : null
    // Unknown names take just as long, so names cannot be guessed by timing.
    const hash = await derive(password, user?.salt ?? 'none', 64)
    if (!user || !same(hash, Buffer.from(user.hash, 'hex'))) return null
    this.failures.delete(ip)
    Object.assign(guard, { wrong: [], until: 0 })
    return this.token(name, user)
  }

  token(name: string, user: User): string {
    const exp = Date.now() + SESSION_DAYS * DAY
    return `${name}:${exp}:${this.sign(name, exp, user)}`
  }

  /** Changing a password or removing a user ends their sessions, because the hash is part of the signature. */
  account(token: string | undefined): Account | null {
    const [name = '', exp = '', sig = ''] = (token ?? '').split(':')
    const users = this.store.users()
    if (!Object.hasOwn(users, name) || !(Number(exp) > Date.now())) return null
    const user = users[name]!
    if (!same(Buffer.from(sig), Buffer.from(this.sign(name, Number(exp), user)))) return null
    return { name, role: user.role ?? 'admin', mustChange: user.mustChange === true }
  }

  private sign(name: string, exp: number, user: User) {
    return createHmac('sha256', this.secret).update(`${name}:${exp}:${user.hash}`).digest('hex')
  }
}
