import { useEffect, useRef, useState, type ReactNode } from 'react'
import { registerAgentTabs } from './agentBridge'
import logo from '../../../build/icon.svg'
import { api } from './api'
import Studio from './views/Studio'
import Library from './views/Library'
import Settings from './views/Settings'
import Editor from './views/Editor'
import Assets from './views/Assets'
import Footage from './views/Footage'
import RecordApp from './views/RecordApp'
import MarketBusiness from './views/MarketBusiness'
import Projects from './views/Projects'
import ProjectSwitcher from './components/ProjectSwitcher'
import Updater from './components/Updater'
import { PlanBadge, useAccount } from './components/Account'
import { AccountGate } from './components/Welcome'

type Tab = 'studio' | 'footage' | 'apps' | 'market' | 'library' | 'assets' | 'editor' | 'settings' | 'projects'

/** Editor isn't a top-level tab any more — it opens from a video ("Change a scene") and lights up My videos. */
const TABS: Array<{ id: Tab; label: string; icon: ReactNode; tip: string }> = [
  { id: 'studio', label: 'Create', icon: <><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 16v4M17 18h4" /></>, tip: 'Describe a video and watch it get made' },
  { id: 'footage', label: 'Edit footage', icon: <><circle cx="6" cy="7" r="2.6" /><circle cx="6" cy="17" r="2.6" /><path d="M8.2 8.6 20 17M8.2 15.4 20 7" /></>, tip: 'Cut, join and add music to videos you already have' },
  { id: 'apps', label: 'Record an app', icon: <><rect x="3" y="4" width="18" height="13" rx="2.5" /><path d="M8 21h8M12 17v4" /><circle cx="12" cy="10.5" r="2.5" /></>, tip: 'Give us a web app and we record a polished video of it, with private details hidden' },
  { id: 'market', label: 'Market my business', icon: <><path d="M4 10v4h3l8 5V5L7 10z" /><path d="M18 9a4 4 0 0 1 0 6" /></>, tip: 'Give us your website and we write and make problem–solution videos for it' },
  { id: 'library', label: 'My videos', icon: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m10 9 5 3-5 3z" /></>, tip: 'Everything you have made' },
  { id: 'assets', label: 'Library', icon: <><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 12.5 9 5 9-5M3 16.5l9 5 9-5" /></>, tip: 'Pictures, clips, voices and music your videos reuse' },
  { id: 'settings', label: 'Settings', icon: <><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>, tip: 'Your AI keys, models and costs' }
]

export default function App() {
  const [tab, setTab] = useState<Tab>('studio')
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('vg.navCollapsed') === '1'
    } catch {
      return false
    }
  })
  const toggleNav = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem('vg.navCollapsed', c ? '0' : '1')
      } catch {
        /* not remembered */
      }
      return !c
    })
  const [editorProjectId, setEditorProjectId] = useState<string | null>(null)
  /** the project "Manage projects" opens on (absent = the one in use) */
  const [projectToManage, setProjectToManage] = useState<string | undefined>(undefined)
  const [account, setAccount] = useAccount()
  const [skipped, setSkipped] = useState(() => {
    try {
      return localStorage.getItem('vg.skipSignIn') === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    const show = () => setSkipped(false)
    window.addEventListener('videogen:sign-in', show)
    return () => window.removeEventListener('videogen:sign-in', show)
  }, [])
  const skip = () => {
    setSkipped(true)
    try {
      localStorage.setItem('vg.skipSignIn', '1')
    } catch {
      /* the choice just isn't remembered */
    }
  }
  const gate = account && !account.signedIn && !skipped

  const openEditor = (id?: string) => {
    setEditorProjectId(id ?? null)
    setTab('editor')
  }

  const openProjects = (id?: string) => {
    setProjectToManage(id)
    setTab('projects')
  }

  const activeTab = tab === 'editor' ? 'library' : tab

  // AI agents: let the live-screen tools read and change the tab, and show the banner while one is acting
  const tabRef = useRef(tab)
  tabRef.current = tab
  useEffect(() => {
    registerAgentTabs({ get: () => tabRef.current, set: (t) => setTab(t as Tab) })
    return () => registerAgentTabs(null)
  }, [])
  const [agentUntil, setAgentUntil] = useState(0)
  const [, tick] = useState(0)
  useEffect(() => {
    const on = () => setAgentUntil(Date.now() + 10_000)
    window.addEventListener('videogen:agent-active', on)
    return () => window.removeEventListener('videogen:agent-active', on)
  }, [])
  useEffect(() => {
    if (!agentUntil) return
    const left = agentUntil - Date.now()
    if (left <= 0) return
    const t = setTimeout(() => tick((n) => n + 1), left + 50)
    return () => clearTimeout(t)
  }, [agentUntil])
  const agentActive = agentUntil > Date.now()
  const stopAgent = async () => {
    setAgentUntil(0)
    try {
      await api.agent.stop()
    } catch {
      /* nothing to stop */
    }
  }

  return (
    <div className="flex h-full">
      {/* left menu */}
      <aside className={`flex ${collapsed ? 'w-[68px]' : 'w-56'} shrink-0 flex-col border-r border-ink/10 bg-[#090c15] transition-[width]`}>
        <div className={`titlebar-drag flex h-14 shrink-0 items-center gap-2 ${collapsed ? 'justify-center px-2' : 'px-4'}`}>
          <img src={logo} alt="" className="h-8 w-8" />
          {!collapsed && (
            <span className="font-display text-[15px] font-bold leading-tight tracking-tight">
              VideoGen <span className="text-berry">Studio</span>
            </span>
          )}
        </div>
        <nav className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3">
          {TABS.filter((t) => t.id !== 'settings').map((t) => (
            <button
              key={t.id}
              data-agent={`nav.${t.id}`}
              onClick={() => setTab(t.id)}
              title={t.tip}
              className={`flex items-center ${collapsed ? 'justify-center px-0' : 'px-3.5'} rounded-xl py-2.5 text-left text-sm font-bold transition-all active:scale-95 ${
                activeTab === t.id ? 'nav-on' : 'text-ink/60 hover:bg-ink/5 hover:text-ink'
              }`}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" className={`h-[18px] w-[18px] shrink-0 fill-none stroke-current stroke-[1.8] [stroke-linecap:round] [stroke-linejoin:round] ${activeTab === t.id ? 'text-berry' : ''} ${collapsed ? '' : 'mr-2.5'}`}>{t.icon}</svg>
              {!collapsed && t.label}
            </button>
          ))}
          <div className="mt-auto flex flex-col gap-2 pt-3">
            {collapsed ? (
              <button
                onClick={() => (account?.signedIn ? setTab('settings') : setSkipped(false))}
                title={account?.signedIn ? 'Your plan' : 'Sign in'}
                className="flex items-center justify-center rounded-xl bg-gradient-to-r from-berry to-grape py-2.5 text-base text-paper"
              >
                👑
              </button>
            ) : (
              <PlanBadge status={account} onClick={() => (account?.signedIn ? setTab('settings') : setSkipped(false))} />
            )}
            {TABS.filter((t) => t.id === 'settings').map((t) => (
              <button
                key={t.id}
                data-agent={`nav.${t.id}`}
                onClick={() => setTab(t.id)}
                title={t.tip}
                className={`flex items-center ${collapsed ? 'justify-center px-0' : 'px-3.5'} rounded-xl py-2.5 text-left text-sm font-bold transition-all active:scale-95 ${
                  activeTab === t.id ? 'nav-on' : 'text-ink/60 hover:bg-ink/5 hover:text-ink'
                }`}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" className={`h-[18px] w-[18px] shrink-0 fill-none stroke-current stroke-[1.8] [stroke-linecap:round] [stroke-linejoin:round] ${activeTab === t.id ? 'text-berry' : ''} ${collapsed ? '' : 'mr-2.5'}`}>{t.icon}</svg>
                {!collapsed && t.label}
              </button>
            ))}
            <button
              onClick={toggleNav}
              title={collapsed ? 'Expand menu' : 'Collapse menu'}
              className="flex items-center justify-center rounded-xl py-2 text-sm font-bold text-ink/40 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              {collapsed ? '»' : '« Collapse'}
            </button>
          </div>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      {/* window bar: project switcher, drag area, controls */}
      <div className="titlebar-drag flex h-11 shrink-0 items-stretch justify-between">
        <div className="flex min-w-0 items-center pl-4">{!gate && <ProjectSwitcher onManage={openProjects} />}</div>
        <div className="titlebar-nothing flex items-stretch" data-agent-human>
          {/* window controls — Windows style, full-height hit targets */}
          <div className="flex items-stretch">
            <button
              onClick={() => api.windowControls.minimize()}
              title="Minimize"
              className="flex w-11 items-center justify-center text-ink/50 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" strokeWidth="1" /></svg>
            </button>
            <button
              onClick={() => api.windowControls.toggleMaximize()}
              title="Maximize / Restore"
              className="flex w-11 items-center justify-center text-ink/50 transition-colors hover:bg-ink/5 hover:text-ink"
            >
              <svg width="10" height="10" viewBox="0 0 10 10">
                <rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
            <button
              onClick={() => api.windowControls.close()}
              title="Close"
              className="flex w-11 items-center justify-center text-ink/50 transition-colors hover:bg-[#e81123] hover:text-white"
            >
              <svg width="10" height="10" viewBox="0 0 10 10">
                <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
          </div>
        </div>
      </div>


      {agentActive && (
        <div role="status" className="flex shrink-0 items-center justify-between gap-3 bg-grape px-4 py-1.5 text-sm font-bold text-paper" data-agent-human>
          <span>🤖 An AI agent is using the app</span>
          <button data-agent="agent.stop" onClick={stopAgent} className="rounded-lg bg-card px-3 py-0.5 text-xs font-black text-grape hover:bg-card/90">
            Stop
          </button>
        </div>
      )}

      <Updater mode="banner" />

      {/* content */}
      <div className="min-h-0 flex-1">
        {gate && <AccountGate status={account} onDone={(s) => (setAccount(s), setTab('studio'))} onSkip={skip} />}
        {!gate && tab === 'studio' && <Studio onOpenEditor={() => openEditor()} onOpenSettings={() => setTab('settings')} />}
        {!gate && tab === 'footage' && <Footage onOpenSettings={() => setTab('settings')} />}
        {!gate && tab === 'apps' && <RecordApp onOpenSettings={() => setTab('settings')} />}
        {!gate && tab === 'market' && <MarketBusiness onOpenSettings={() => setTab('settings')} />}
        {!gate && tab === 'library' && <Library onOpenEditor={openEditor} />}
        {!gate && tab === 'editor' && (
          <Editor
            key={editorProjectId ?? 'default'}
            initialProjectId={editorProjectId}
            onBack={() => setTab('library')}
          />
        )}
        {!gate && tab === 'assets' && <Assets />}
        {!gate && tab === 'projects' && <Projects initialId={projectToManage} />}
        {!gate && tab === 'settings' && <Settings />}
      </div>
      </div>
    </div>
  )
}
