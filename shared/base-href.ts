const BASE = /(<base\s(?:[^>]*?\s)?href\s*=\s*)("([^"]*)"|'([^']*)')/i

export function readBaseHref(html: string): string | null {
  const m = BASE.exec(html)
  return m?.[3] || m?.[4] || null
}

/** Replaces the existing value, or adds the tag right after <head>. */
export function patchBaseHref(html: string, href: string): string {
  if (BASE.test(html)) return html.replace(BASE, (_all, start: string) => `${start}"${href}"`)
  const head = /<head(?:\s[^>]*)?>/i
  if (!head.test(html)) throw new Error('The new index.html has no <head>, so <base href> could not be added.')
  return html.replace(head, (tag) => `${tag}\n  <base href="${href}">`)
}
