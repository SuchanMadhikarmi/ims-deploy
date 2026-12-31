// Sends email through Zoho ZeptoMail. Settings live in data/email.json, never in the code.
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Deployment, EmailSettings, Step } from '../shared/types.ts'
import { readJson, writeJson, type Store } from './store.ts'

const ZOHO = 'https://cpaas.zoho.com/v1.1/email'

export interface StoredEmail extends Omit<EmailSettings, 'hasKey'> {
  key: string
}
export interface Mail {
  to: string[]
  subject: string
  title: string
  text: string[]
  facts?: [string, string][]
  button?: { label: string; url: string }
}
export type Transport = (settings: StoredEmail, mail: Mail) => Promise<void>

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
/** Git errors can quote a remote address with a password in it. */
const redact = (s: string) => s.replace(/(\w+:\/\/)[^\s/@]+@/g, '$1')

function plain(m: Mail): string {
  const facts = m.facts?.map(([k, v]) => `${k}: ${v}`).join('\n')
  return [m.title, ...m.text, facts, m.button && `${m.button.label}: ${m.button.url}`].filter(Boolean).join('\n\n')
}
function html(m: Mail): string {
  const p = (s: string) => `<p style="margin:0 0 16px">${escape(s)}</p>`
  const facts = m.facts?.map(([k, v]) =>
    `<tr><td style="padding:6px 20px 6px 0;color:#666;vertical-align:top;white-space:nowrap">${escape(k)}</td><td style="padding:6px 0">${escape(v)}</td></tr>`).join('')
  return `<div style="font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111;max-width:560px;padding:24px">
<h1 style="font-size:20px;margin:0 0 16px">${escape(m.title)}</h1>
${m.text.map(p).join('\n')}
${facts ? `<table style="border-collapse:collapse;font-size:14px;margin:0 0 20px">${facts}</table>` : ''}
${m.button ? `<p style="margin:0 0 24px"><a href="${escape(m.button.url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px">${escape(m.button.label)}</a></p>` : ''}
<p style="color:#666;font-size:12px;margin:0">Sent by IMS Deploy</p></div>`
}

/** One more try when Zoho is unreachable or busy. A refusal is final. */
export const zoho: Transport = async (settings, mail) => {
  const body = JSON.stringify({
    from: { address: settings.from, name: 'IMS Deploy' },
    to: mail.to.map((address) => ({ email_address: { address } })),
    subject: mail.subject, textbody: plain(mail), htmlbody: html(mail),
    // Tracking would rewrite the password links to go through another site.
    track_clicks: false, track_opens: false,
  })
  for (let attempt = 1; ; attempt++) {
    let problem: string
    try {
      const res = await fetch(ZOHO, {
        method: 'POST', body, signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Zoho-enczapikey ${settings.key}`, 'content-type': 'application/json', accept: 'application/json' },
      })
      if (res.ok) return
      problem = zohoError(res.status, await res.text())
      if (res.status < 500 && res.status !== 429) throw new Refused(problem)
    } catch (e) {
      if (e instanceof Refused) throw e
      problem ??= 'Zoho could not be reached from this server.'
    }
    if (attempt === 2) throw new Error(problem)
    await sleep(3000)
  }
}
class Refused extends Error {}

export function zohoError(status: number, text: string): string {
  try {
    const { error } = JSON.parse(text) as { error: { message: string; details?: { message?: string; inner_error?: { message?: string } }[] } }
    const d = error.details?.[0]
    return `Zoho refused the email: ${d?.inner_error?.message || d?.message || error.message}`
  } catch {
    return `Zoho answered with an error (${status}).`
  }
}

export class Mailer {
  private store: Store
  private transport: Transport

  constructor(store: Store, transport: Transport = zoho) {
    this.store = store
    this.transport = transport
  }

  get file() {
    return join(this.store.dir, 'email.json')
  }
  settings(): StoredEmail | null {
    return readJson<StoredEmail | null>(this.file, null)
  }
  save(settings: StoredEmail) {
    writeJson(this.file, settings)
  }

  async send(mail: Mail) {
    const settings = this.settings()
    if (!settings) throw new Error('Email is not set up yet.')
    await this.transport(settings, mail)
  }

  /** For mail nobody is waiting for. A problem goes to the activity log and never disturbs a deployment. */
  private background(what: string, make: (s: StoredEmail) => Mail) {
    const run = async () => {
      const settings = this.settings()
      if (!settings) return
      const mail = make(settings)
      if (mail.to.length) await this.transport(settings, mail)
    }
    run().catch((e: Error) => {
      console.error(`Email about ${what} was not sent: ${e.message}`)
      this.store.record('IMS Deploy', 'email', `failed to send the email about ${what}. ${e.message}`, 'local')
    })
  }

  resetLink(name: string, email: string, token: string, minutes: number) {
    this.background(`the password reset of ${name}`, ({ appUrl }) => ({
      to: [email], subject: 'Reset your IMS Deploy password', title: 'Reset your password',
      text: [
        `Someone asked for a new password for the account ${name}. The link works once, for ${minutes} minutes.`,
        'If this was not you, ignore this email. Your password stays the same.',
      ],
      // After the #, so the token never reaches a server log.
      button: { label: 'Choose a new password', url: `${appUrl}/reset#${token}` },
    }))
  }

  /** `step` is set while the deployment waits for a decision, and empty once it has ended. */
  deployment(d: Deployment, step?: Step) {
    const where = d.plan.domain ?? 'this server'
    const failed = step ?? d.steps.findLast((s) => s.state === 'failed')
    const [subject, title] = step
      ? [`needs a decision`, `Deployment #${d.id} failed and is waiting`]
      : d.status === 'success' ? ['recovered', `Deployment #${d.id} finished after all`]
      : d.status === 'partial' ? ['partly failed', `Deployment #${d.id} partly failed`]
      : d.status === 'interrupted' ? ['was interrupted', `Deployment #${d.id} was interrupted`]
      : ['failed', `Deployment #${d.id} failed`]
    const facts: [string, string][] = [
      ['Site', where], ['Server', hostname()], ['Started by', d.user],
      ...(d.plan.frontend ? [['Frontend', d.plan.frontend.tag ?? d.plan.frontend.branch] as [string, string]] : []),
      ...(d.plan.backend ? [['Backend', d.plan.backend.tag ?? d.plan.backend.branch] as [string, string]] : []),
      ...(failed && d.status !== 'success' ? [['Failed step', failed.title], ['Error', redact(failed.error ?? 'Unknown')]] as [string, string][] : []),
      ...(!step && d.summary ? [['Result', redact(d.summary)] as [string, string]] : []),
    ]
    this.background(`deployment #${d.id}`, ({ alerts, appUrl }) => ({
      to: alerts, subject: `Deployment #${d.id} on ${where} ${subject}`, title, facts,
      text: step ? ['Open it to retry or stop. No other deployment can start until then.'] : [],
      button: { label: 'Open the deployment', url: `${appUrl}/deployments/${d.id}` },
    }))
  }

  restartFailed(service: string, user: string, state: string) {
    this.background(`the restart of ${service}`, ({ alerts, appUrl }) => ({
      to: alerts, subject: `${service} did not restart properly`, title: `${service} did not restart properly`, text: [],
      facts: [['Server', hostname()], ['Restarted by', user], ['State now', state]],
      button: { label: 'Open environments', url: `${appUrl}/environments` },
    }))
  }
}
