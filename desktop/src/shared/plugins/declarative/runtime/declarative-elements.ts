/** JSX element factory for the guest `murcott` module. Elements are plain data until rendered. */

export const MURCOTT_ELEMENT = Symbol.for('murcott.declarative.element')
export const Fragment = Symbol.for('murcott.declarative.fragment')

export type MurcottProps = Record<string, unknown>
/** Loosely typed on purpose: author-facing prop types live in the published `murcott` typings. */
export type MurcottComponent = (props: MurcottProps) => unknown
export type MurcottElementType = string | typeof Fragment | MurcottComponent

export type MurcottElement = {
  readonly $$typeof: typeof MURCOTT_ELEMENT
  readonly type: MurcottElementType
  readonly props: MurcottProps
  readonly key: string | undefined
}

export function isMurcottElement(value: unknown): value is MurcottElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$$typeof' in value &&
    value.$$typeof === MURCOTT_ELEMENT
  )
}

function createElement(
  type: MurcottElementType,
  props: MurcottProps,
  key: unknown
): MurcottElement {
  return Object.freeze({
    $$typeof: MURCOTT_ELEMENT,
    type,
    props,
    key: key === undefined || key === null ? undefined : String(key)
  })
}

/** Automatic runtime (`jsx`/`jsxs`/`jsxDEV`): children arrive inside `props`. */
export function jsx(
  type: MurcottElementType,
  props: MurcottProps | null,
  key?: unknown
): MurcottElement {
  const { key: propKey, ...rest } = props ?? {}
  return createElement(type, rest, key ?? propKey)
}

/** Classic runtime (`h`, `jsxFactory`): children arrive as trailing arguments. */
export function h(
  type: MurcottElementType,
  props: MurcottProps | null,
  ...children: unknown[]
): MurcottElement {
  const { key, ...rest } = props ?? {}
  if (children.length > 0) {
    rest.children = children.length === 1 ? children[0] : children
  }
  return createElement(type, rest, key)
}
