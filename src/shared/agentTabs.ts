/** The app's top-level tabs, as an AI agent names them (shared by the main-process tools and the renderer bridge). */
export const AGENT_TABS = [
  { id: 'studio', name: 'Create' },
  { id: 'footage', name: 'Edit footage' },
  { id: 'apps', name: 'Record an app' },
  { id: 'market', name: 'Market my business' },
  { id: 'library', name: 'My videos' },
  { id: 'assets', name: 'Library' },
  { id: 'settings', name: 'Settings' },
  { id: 'projects', name: 'Projects' }
] as const

export type AgentTabId = (typeof AGENT_TABS)[number]['id']

/** "create", "Edit Footage", "my-videos" or an internal id → the tab id, or null */
export function resolveAgentTab(name: string): AgentTabId | null {
  const n = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '')
  // display names first: "Library" is the assets tab, while the internal id `library` is My videos
  for (const t of AGENT_TABS) if (t.name.toLowerCase().replace(/[^a-z0-9]+/g, '') === n) return t.id
  for (const t of AGENT_TABS) if (t.id === n) return t.id
  return null
}
