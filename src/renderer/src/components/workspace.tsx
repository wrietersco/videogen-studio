import { useEffect, useState } from 'react'
import { api, type Workspace, type WorkspaceState } from '../api'

/** "Projects" on screen (workspaces in code): what every screen needs to follow the current one. */

/** every project and the current one, kept up to date; null until first read */
export function useWorkspaces(): WorkspaceState | null {
  const [state, setState] = useState<WorkspaceState | null>(null)
  useEffect(() => {
    let live = true
    const off = api.workspace.onChange((s) => live && setState(s))
    api.workspace
      .state()
      .then((s) => live && setState(s))
      .catch((e) => console.warn('[projects] could not be read', e))
    return () => {
      live = false
      off()
    }
  }, [])
  return state
}

export const activeOf = (s: WorkspaceState | null): Workspace | null => s?.workspaces.find((w) => w.id === s.activeId) ?? null

/** the small line in a tool's header saying which project new work joins */
export function ProjectLabel({ className = '' }: { className?: string }) {
  const current = activeOf(useWorkspaces())
  if (!current) return null
  return (
    <div className={className}>
      <span
        data-testid="project-label"
        title="New work you make here joins this project. Switch projects at the top of the window."
        className="inline-flex max-w-full items-center gap-1.5 rounded-full border-2 border-grape/20 bg-grape-soft px-3 py-1 text-xs font-bold text-grape"
      >
        <span aria-hidden>📁</span>
        <span className="truncate">Project: {current.name}</span>
      </span>
    </div>
  )
}
