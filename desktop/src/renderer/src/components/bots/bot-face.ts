// Geometry, palette and eye coordinates adapted from Alma, bots_avatar.go (MIT, see THIRD_PARTY.md).
export const FACE_SHAPES = [
  {
    id: 'orb',
    title: 'Orb',
    y: 16,
    scale: 1,
    d: 'M16 3.6 C22.85 3.6 28.4 9.15 28.4 16 C28.4 22.85 22.85 28.4 16 28.4 C9.15 28.4 3.6 22.85 3.6 16 C3.6 9.15 9.15 3.6 16 3.6 Z'
  },
  {
    id: 'squircle',
    title: 'Squircle',
    y: 16,
    scale: 1,
    d: 'M16 3.8 C24.8 3.8 28.2 7.2 28.2 16 C28.2 24.8 24.8 28.2 16 28.2 C7.2 28.2 3.8 24.8 3.8 16 C3.8 7.2 7.2 3.8 16 3.8 Z'
  },
  {
    id: 'pebble',
    title: 'Pebble',
    y: 16.8,
    scale: 1,
    d: 'M16 5.6 C23.6 5.6 29.4 10.2 29.4 17.0 C29.4 23.4 24.8 27.2 16 27.2 C7.2 27.2 2.6 23.4 2.6 17.0 C2.6 10.2 8.4 5.6 16 5.6 Z'
  },
  {
    id: 'pill',
    title: 'Pill',
    y: 15,
    scale: 0.94,
    d: 'M16 3.0 C21.41 3.0 25.8 7.39 25.8 12.8 L25.8 19.2 C25.8 24.61 21.41 29.0 16 29.0 C10.59 29.0 6.2 24.61 6.2 19.2 L6.2 12.8 C6.2 7.39 10.59 3.0 16 3.0 Z'
  },
  {
    id: 'bean',
    title: 'Bean',
    y: 16,
    scale: 0.96,
    d: 'M12.4 6.6 L19.6 6.6 C24.8 6.6 29.0 10.8 29.0 16.0 C29.0 21.2 24.8 25.4 19.6 25.4 L12.4 25.4 C7.2 25.4 3.0 21.2 3.0 16.0 C3.0 10.8 7.2 6.6 12.4 6.6 Z'
  },
  {
    id: 'dome',
    title: 'Dome',
    y: 17.6,
    scale: 0.98,
    d: 'M16 3.8 C22.96 3.8 28.4 9.24 28.4 16.2 L28.4 23.4 C28.4 26.2 26.2 28.2 23.4 28.2 L8.6 28.2 C5.8 28.2 3.6 26.2 3.6 23.4 L3.6 16.2 C3.6 9.24 9.04 3.8 16 3.8 Z'
  },
  {
    id: 'egg',
    title: 'Egg',
    y: 17.3,
    scale: 0.94,
    d: 'M16 3.2 C21.8 3.2 27.0 10.6 27.0 18.2 C27.0 24.6 22.4 28.8 16 28.8 C9.6 28.8 5.0 24.6 5.0 18.2 C5.0 10.6 10.2 3.2 16 3.2 Z'
  },
  {
    id: 'drop',
    title: 'Drop',
    y: 19.1,
    scale: 0.9,
    d: 'M16 3.6 C17.8 3.6 27.2 12.4 27.2 19.2 C27.2 24.9 22.4 28.8 16 28.8 C9.6 28.8 4.8 24.9 4.8 19.2 C4.8 12.4 14.2 3.6 16 3.6 Z'
  },
  {
    id: 'cloud',
    title: 'Cloud',
    y: 18,
    scale: 0.92,
    d: 'M16 5.8 C19.9 5.8 22.9 8.4 23.4 12.0 C26.8 12.3 29.2 14.9 29.2 18.4 C29.2 22.4 26.2 25.4 22.0 25.4 L10.0 25.4 C5.8 25.4 2.8 22.4 2.8 18.4 C2.8 14.9 5.2 12.3 8.6 12.0 C9.1 8.4 12.1 5.8 16 5.8 Z'
  },
  {
    id: 'hex',
    title: 'Hex',
    y: 16,
    scale: 0.96,
    d: 'M13.6 4.2 C15.1 3.3 16.9 3.3 18.4 4.2 L25.6 8.4 C27.1 9.3 28.0 10.9 28.0 12.6 L28.0 19.4 C28.0 21.1 27.1 22.7 25.6 23.6 L18.4 27.8 C16.9 28.7 15.1 28.7 13.6 27.8 L6.4 23.6 C4.9 22.7 4.0 21.1 4.0 19.4 L4.0 12.6 C4.0 10.9 4.9 9.3 6.4 8.4 Z'
  },
  {
    id: 'diamond',
    title: 'Diamond',
    y: 16,
    scale: 0.88,
    d: 'M16 3.4 C19.6 3.4 28.6 12.4 28.6 16.0 C28.6 19.6 19.6 28.6 16.0 28.6 C12.4 28.6 3.4 19.6 3.4 16.0 C3.4 12.4 12.4 3.4 16 3.4 Z'
  },
  {
    id: 'shield',
    title: 'Shield',
    y: 14.8,
    scale: 0.96,
    d: 'M16 3.6 C20.8 3.6 25.0 4.6 26.8 5.6 C27.8 6.2 28.2 7.2 28.2 8.4 L28.2 15.4 C28.2 22.2 22.8 26.8 17.6 28.4 C16.6 28.7 15.4 28.7 14.4 28.4 C9.2 26.8 3.8 22.2 3.8 15.4 L3.8 8.4 C3.8 7.2 4.2 6.2 5.2 5.6 C7.0 4.6 11.2 3.6 16 3.6 Z'
  }
] as const

export const FACE_EXPRESSIONS = [
  { id: 'calm', title: 'Calm' },
  { id: 'happy', title: 'Happy' },
  { id: 'wink', title: 'Wink' },
  { id: 'keen', title: 'Keen' },
  { id: 'focus', title: 'Focus' },
  { id: 'wow', title: 'Wide' },
  { id: 'doze', title: 'Sleepy' },
  { id: 'curio', title: 'Curious' }
] as const

export const FACE_COLORS = [
  { id: 'ink', hex: '#1f1f23' },
  { id: 'stone', hex: '#6b6b70' },
  { id: 'cream', hex: '#eceae4' },
  { id: 'slate', hex: '#52647a' },
  { id: 'indigo', hex: '#565e8a' },
  { id: 'sage', hex: '#527966' },
  { id: 'teal', hex: '#447478' },
  { id: 'ochre', hex: '#a8844c' },
  { id: 'terra', hex: '#a86452' },
  { id: 'rose', hex: '#9a6374' },
  { id: 'plum', hex: '#735f84' },
  { id: 'umber', hex: '#7c6352' }
] as const

type Shape = (typeof FACE_SHAPES)[number]
type Expression = (typeof FACE_EXPRESSIONS)[number]
export type FaceChoice = { avatar: string; avatarColor: string }

export const DEFAULT_FACE = { avatar: 'f:orb:calm', avatarColor: '#52647a' }

export function readFace(token: string): { shape: Shape; expression: Expression } {
  const [, shape, expression] = token.split(':')
  return {
    shape: FACE_SHAPES.find((item) => item.id === shape) ?? FACE_SHAPES[0],
    expression: FACE_EXPRESSIONS.find((item) => item.id === expression) ?? FACE_EXPRESSIONS[0]
  }
}

export function faceToken(shape: Shape, expression: Expression): string {
  return `f:${shape.id}:${expression.id}`
}

export function randomFace(current: FaceChoice): FaceChoice {
  const i = Math.floor(Math.random() * FACE_SHAPES.length)
  const expression = FACE_EXPRESSIONS[Math.floor(Math.random() * FACE_EXPRESSIONS.length)]
  const avatarColor = FACE_COLORS[Math.floor(Math.random() * FACE_COLORS.length)].hex
  const avatar = faceToken(FACE_SHAPES[i], expression)
  return {
    avatar:
      avatar === current.avatar && current.avatarColor === avatarColor
        ? faceToken(FACE_SHAPES[(i + 1) % FACE_SHAPES.length], expression)
        : avatar,
    avatarColor
  }
}

const left = '<rect x="-5.55" y="-3.1" width="2.7" height="6.2" rx="1.35"/>'
const eyes: Record<Expression['id'], string> = {
  calm: `${left}<rect x="2.85" y="-3.1" width="2.7" height="6.2" rx="1.35"/>`,
  happy:
    '<path d="M-6.4 1.1 C-5.4 -1.9 -3 -1.9 -2 1.1 M2 1.1 C3 -1.9 5.4 -1.9 6.4 1.1" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  wink: `${left}<path d="M2 1 C3 -1.9 5.4 -1.9 6.4 1" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>`,
  keen: '<rect x="-4.15" y="-4.1" width="2.7" height="6.6" rx="1.35"/><rect x="3.95" y="-4.1" width="2.7" height="6.6" rx="1.35"/>',
  focus:
    '<rect x="-6.4" y="-1.15" width="4.4" height="2.3" rx="1.15"/><rect x="2" y="-1.15" width="4.4" height="2.3" rx="1.15"/>',
  wow: '<circle cx="-4.45" cy="0" r="2.55"/><circle cx="4.45" cy="0" r="2.55"/>',
  doze: '<path d="M-6.4 -.4 C-5.3 2 -3.1 2 -2 -.4 M2 -.4 C3.1 2 5.3 2 6.4 -.4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  curio:
    '<rect x="-5.6" y="-3.8" width="2.7" height="7.2" rx="1.35"/><circle cx="4.35" cy=".4" r="1.95"/>'
}

const images = new Map<string, string>()

// Share one image across the picker, the sidebar, mentions and transcript rows. No user markup.
export function faceImage(token: string, color?: string | null): string {
  const { shape, expression } = readFace(token)
  const body = color && /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_FACE.avatarColor
  const key = faceToken(shape, expression) + body
  const cached = images.get(key)
  if (cached) {
    return cached
  }
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(body.slice(i, i + 2), 16))
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  const ink = '#1f1f23'
  const paper = '#faf9f6'
  const eye = luminance > 0.62 ? ink : paper
  const rim =
    luminance > 0.8
      ? `stroke="${ink}" stroke-opacity=".22"`
      : luminance < 0.22
        ? `stroke="${paper}" stroke-opacity=".34"`
        : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="${shape.d}" fill="${body}" ${rim}/><g color="${eye}" fill="currentColor" transform="translate(16 ${shape.y}) scale(${shape.scale})">${eyes[expression.id]}</g></svg>`
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  const oldest = images.keys().next()
  if (images.size >= 256 && !oldest.done) {
    images.delete(oldest.value)
  }
  images.set(key, src)
  return src
}
