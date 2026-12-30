import { createContext, useContext } from 'react'

export interface AppState {
  user: string
  hostname: string
  demo: boolean
  nginx: string
  active: { id: number; user: string; status: 'running' | 'paused'; domain: string | null } | null
}
export const AppContext = createContext<{ state: AppState; reload: () => void } | null>(null)
export const useAppState = () => useContext(AppContext)!
