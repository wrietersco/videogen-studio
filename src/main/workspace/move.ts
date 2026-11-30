import { PERSONAL_WORKSPACE_ID, isWorkspaceId, type InWorkspace, type Workspace } from '../../shared/workspace'

/** the project a Move may go to: Personal, or a project that exists and is not archived; anything else is null */
export function moveTargetOf(store: { get(id: string): Workspace | null }, id: unknown): string | null {
  if (typeof id !== 'string') return null
  if (id === PERSONAL_WORKSPACE_ID) return id
  if (!isWorkspaceId(id)) return null
  const w = store.get(id)
  return w && !w.archived ? w.id : null
}

/** a record moved to a project (Personal = no project id, as before projects existed); only ever on the person's say-so */
export function withWorkspace<T extends InWorkspace>(record: T, target: string): T {
  const next = { ...record }
  if (target === PERSONAL_WORKSPACE_ID) delete next.workspaceId
  else next.workspaceId = target
  return next
}
