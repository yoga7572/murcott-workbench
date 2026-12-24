export type MurcottWorkspaceLayout = {
  path: string
  nestWorkspaces: boolean
}

export function normalizeWorkspaceDirHistory(value: unknown): MurcottWorkspaceLayout[] {
  return Array.isArray(value) ? value.filter(isMurcottWorkspaceLayout) : []
}

function isMurcottWorkspaceLayout(value: unknown): value is MurcottWorkspaceLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'nestWorkspaces' in value &&
    typeof value.nestWorkspaces === 'boolean'
  )
}
