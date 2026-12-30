import { useCallback, useEffect, useRef, useState } from 'react'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Set by App: called when the session has ended. */
export const session = { onExpired: () => {} }

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'x-ims-deploy': '1', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'IMS Deploy is not reachable.')
  }
  const data = await res.json().catch(() => null)
  if (res.ok && data !== null) return data as T
  if (res.status === 401 && path !== '/login') session.onExpired()
  // While nginx restarts, its own error page arrives instead of JSON.
  throw new ApiError(res.status, data?.error ?? 'IMS Deploy is not reachable.')
}

/** Loads `path`, and again every `every` ms. `null` loads nothing. */
export function useApi<T>(path: string | null, every?: number) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path: null })
  const [loading, setLoading] = useState(false)
  const latest = useRef(0)

  const load = useCallback(async () => {
    if (!path) return
    const call = ++latest.current
    setLoading(true)
    try {
      const data = await api<T>(path)
      if (call === latest.current) setState({ path, data })
    } catch (e) {
      // Keep showing the last good data next to the error.
      if (call === latest.current) setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: (e as Error).message }))
    }
    if (call === latest.current) setLoading(false)
  }, [path])

  useEffect(() => {
    void load()
    if (!every) return () => void latest.current++
    const timer = setInterval(() => document.hidden || void load(), every)
    return () => {
      latest.current++
      clearInterval(timer)
    }
  }, [load, every])

  const current = state.path === path ? state : { data: undefined, error: undefined }
  return { data: current.data, error: current.error, loading, reload: load }
}
