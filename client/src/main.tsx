import { Globe, History, Layers, LogOut, Moon, Rocket, Sun, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Link, Route, Switch, useLocation } from 'wouter'
import { api, session, useApi } from './api.ts'
import { AppContext, type AppState } from './app-state.ts'
import { Mark } from './components/Mark.tsx'
import { cx, Dot, IconButton, Notice } from './components/ui.tsx'
import { DeployPage } from './pages/Deploy.tsx'
import { EnvironmentsPage } from './pages/Environments.tsx'
import { HistoryPage } from './pages/History.tsx'
import { LivePage } from './pages/Live.tsx'
import { Login } from './pages/Login.tsx'
import { SitesPage } from './pages/Sites.tsx'
import './styles.css'

const NAV: [string, string, LucideIcon][] = [
  ['/', 'Deploy', Rocket],
  ['/environments', 'Environments', Layers],
  ['/history', 'History', History],
  ['/sites', 'Sites', Globe],
]

function App() {
  const [signedOut, setSignedOut] = useState(false)
  useEffect(() => {
    session.onExpired = () => setSignedOut(true)
  }, [])
  if (signedOut) return <Login onDone={() => setSignedOut(false)} />
  return <Shell onSignOut={() => setSignedOut(true)} />
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const { data: state, error, reload } = useApi<AppState>('/state', 3000)
  const [path] = useLocation()
  if (!state) return <main className="grid min-h-dvh place-items-center text-soft">{error ?? 'Loading'}</main>

  const { active } = state
  const up = state.nginx === 'active'
  return (
    <AppContext value={{ state, reload }}>
      <div className="min-h-dvh md:grid md:grid-cols-[232px_minmax(0,1fr)]">
        <aside className="flex flex-col border-b bg-rail md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
          <div className="flex items-center gap-3 px-4 py-3 md:py-5">
            <Mark />
            <div className="min-w-0 flex-1">
              <p className="font-semibold tracking-[-0.02em]">IMS Deploy</p>
              <p className="truncate font-mono text-xs text-muted" title={state.hostname}>{state.demo ? 'demo' : state.hostname}</p>
            </div>
            <div className="flex md:hidden"><ThemeButton /><SignOut onDone={onSignOut} /></div>
          </div>
          <nav className="flex gap-0.5 overflow-x-auto px-2 pb-2 md:flex-col">
            {NAV.map(([to, label, Icon]) => {
              const here = to === '/' ? path === '/' || path.startsWith('/deployments') : path.startsWith(to)
              return (
                <Link key={to} href={to} aria-current={here ? 'page' : undefined} className={cx('flex h-10 items-center gap-3 rounded-lg px-3 whitespace-nowrap transition-colors', here ? 'bg-raised font-medium text-ink' : 'text-soft hover:bg-raised/60 hover:text-ink')}>
                  <Icon size={16} strokeWidth={1.5} className="max-sm:hidden" />{label}
                </Link>
              )
            })}
          </nav>
          <div className="mt-auto hidden border-t p-3 md:block">
            <p className="flex items-center gap-2 px-1.5 pb-2 text-[13px] text-soft"><Dot tone={up ? 'ok' : 'bad'} /><span className="font-mono text-xs">nginx</span>{up ? 'running' : state.nginx}</p>
            <div className="flex items-center"><span className="min-w-0 flex-1 truncate px-1.5">{state.user}</span><ThemeButton /><SignOut onDone={onSignOut} /></div>
          </div>
        </aside>
        <div className="min-w-0">
          {active && path !== `/deployments/${active.id}` && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-panel px-4 py-2.5 text-[13px] md:px-10">
              <Dot tone={active.status === 'paused' ? 'warn' : 'run'} live={active.status === 'running'} />
              <span className="min-w-0">
                Deployment #{active.id} by {active.user} {active.status === 'paused' ? 'is waiting for a decision' : 'is in progress'}.
                <span className="text-soft"> New deployments are locked until it ends.</span>
              </span>
              <Link href={`/deployments/${active.id}`} className="underline underline-offset-4">Watch it</Link>
            </div>
          )}
          {error && <div className="px-4 pt-4 md:px-10"><Notice tone="warn">{error} Trying again.</Notice></div>}
          <main className="mx-auto max-w-[1360px] px-4 py-6 md:px-10 md:py-10">
            <Switch>
              <Route path="/" component={DeployPage} />
              <Route path="/deployments/:id">{(p) => <LivePage key={p.id} id={Number(p.id)} />}</Route>
              <Route path="/environments" component={EnvironmentsPage} />
              <Route path="/history" component={HistoryPage} />
              <Route path="/sites" component={SitesPage} />
              <Route>This page does not exist. <Link href="/" className="underline underline-offset-4">Go to Deploy</Link></Route>
            </Switch>
          </main>
        </div>
      </div>
    </AppContext>
  )
}

function SignOut({ onDone }: { onDone: () => void }) {
  const click = () => api('/logout', 'POST').then(onDone, () => {})
  return <IconButton label="Sign out" onClick={click}><LogOut size={16} strokeWidth={1.5} /></IconButton>
}

function ThemeButton() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme)
  const next = theme === 'light' ? 'dark' : 'light'
  const click = () => {
    document.documentElement.dataset.theme = next
    localStorage.setItem('theme', next)
    setTheme(next)
  }
  const Icon = theme === 'light' ? Moon : Sun
  return <IconButton label={`Use ${next} theme`} onClick={click}><Icon size={16} strokeWidth={1.5} /></IconButton>
}

if (localStorage.getItem('theme') === 'light') document.documentElement.dataset.theme = 'light'
createRoot(document.getElementById('root')!).render(<App />)
