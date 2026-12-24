import {
  renderPluginEventPayloadMembers,
  renderPluginHostMethodMembers
} from '../authoring/plugin-host-typings'

/** Markers around the generated region of resources/plugins/declarative/murcott.d.ts. */
export const MURCOTT_HOST_TYPINGS_BEGIN = '  // <generated: host methods, from plugin-host-api.ts>'
export const MURCOTT_HOST_TYPINGS_END = '  // </generated>'

/** The panel's host methods as `HostMethods`, from the same generator as `.murcott-shell/types/murcott-host`. */
export function renderMurcottHostTypings(): string {
  return [
    MURCOTT_HOST_TYPINGS_BEGIN,
    '  export type HostMethods = {',
    `${renderPluginHostMethodMembers('    ', { surface: 'panel', compact: true }).trimEnd()}`,
    '  }',
    '  /** Workspace and agent events `on(event)` delivers, with the read capability of their domain. */',
    '  export type PluginEvents = {',
    `${renderPluginEventPayloadMembers('    ').trimEnd()}`,
    '  }',
    MURCOTT_HOST_TYPINGS_END
  ].join('\n')
}

/** `file` with its generated region replaced; throws when the markers are missing. */
export function spliceMurcottHostTypings(file: string): string {
  const begin = file.indexOf(MURCOTT_HOST_TYPINGS_BEGIN)
  const end = file.indexOf(MURCOTT_HOST_TYPINGS_END, begin)
  if (begin === -1 || end === -1) {
    throw new Error('murcott.d.ts lacks the generated host-method markers')
  }
  return (
    file.slice(0, begin) +
    renderMurcottHostTypings() +
    file.slice(end + MURCOTT_HOST_TYPINGS_END.length)
  )
}
