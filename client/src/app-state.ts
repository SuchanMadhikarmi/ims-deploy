import { createContext, useContext } from 'react'
import type { Role } from '../../shared/types.ts'

export interface AppState {
  user: string
  role: Role
  mustChange: boolean
  hostname: string
  demo: boolean
  nginx: string
  active: { id: number; user: string; status: 'running' | 'paused'; domain: string | null } | null
}
export const AppContext = createContext<{ state: AppState; reload: () => void } | null>(null)
export const useAppState = () => useContext(AppContext)!
