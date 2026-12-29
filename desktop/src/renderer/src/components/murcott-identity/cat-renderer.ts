// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7, site/public/cat.js
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import { compileProgram } from './compile-program'
import vertex from './cat.vert.glsl?raw'
import fragment from './cat.frag.glsl?raw'

/** The picture's frame in head radii: half its width, and the height of its top edge. */
export const HALF_WIDTH = 1.18
export const TOP_Y = 1.6775
const EDGE_POINTS = 33

/** One moment of the cat, in head radii. */
export type CatFrame = {
  look: [number, number]
  /** Tilt, turn, lift. */
  pose: [number, number, number]
  pet: number
  /** Fingertip, and its way since the coat last caught up. */
  stroke: [number, number, number, number]
  ears: [number, number]
  sway: readonly number[]
  headShift: [number, number]
  /** Each wrist, its reach and its uncurl. */
  hands: [readonly number[], readonly number[]]
  mood: [number, number]
  lids: [number, number]
  entrance: [number, number]
  ledge: number
  openPaws: boolean
}

export function catRenderer(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement
): ((frame: CatFrame) => void) | null {
  const program = compileProgram(gl, vertex, fragment)
  if (!program) {
    return null
  }
  const uniform = (name: string): WebGLUniformLocation | null =>
    gl.getUniformLocation(program, name)
  const part = uniform('part')
  const at = {
    pose: uniform('pose'),
    look: uniform('look'),
    lids: uniform('lids'),
    ears: uniform('ears'),
    hands: [uniform('paws[0]'), uniform('paws[1]')],
    rimTilt: uniform('rimTilt'),
    sway: uniform('sway'),
    mood: uniform('mood'),
    pet: uniform('pet'),
    stroke: uniform('stroke'),
    headShift: uniform('headShift'),
    entrance: uniform('entrance'),
    edge: uniform('edgeY[0]'),
    scaleY: uniform('scaleY'),
    pixel: uniform('pixel'),
    height: uniform('height'),
    pieces: uniform('pieces')
  }
  const edge = new Float32Array(EDGE_POINTS)
  gl.enable(gl.BLEND)
  return function draw(frame) {
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.uniform3f(at.pose, ...frame.pose)
    gl.uniform2f(at.look, ...frame.look)
    gl.uniform1f(at.pet, frame.pet)
    gl.uniform2f(at.lids, ...frame.lids)
    gl.uniform2f(at.ears, ...frame.ears)
    gl.uniform2fv(at.sway, frame.sway)
    gl.uniform2f(at.mood, ...frame.mood)
    // A level ledge, where the site samples the curve of its horizon.
    gl.uniform1fv(at.edge, edge.fill(frame.ledge))
    gl.uniform2f(at.rimTilt, 0, 0)
    gl.uniform1f(at.scaleY, canvas.width / (HALF_WIDTH * canvas.height))
    gl.uniform1f(at.pixel, (2 * HALF_WIDTH) / canvas.width)
    gl.uniform1f(at.height, canvas.height)
    gl.uniform2f(at.entrance, ...frame.entrance)
    gl.uniform2f(at.headShift, ...frame.headShift)
    gl.uniform4f(at.stroke, ...frame.stroke)
    gl.uniform4fv(at.hands[0], frame.hands[0])
    gl.uniform4fv(at.hands[1], frame.hands[1])
    // The nearest colour wins, with the most coverage of any layer, so
    // the soft end of the foreleg can't cut through the toes behind it.
    gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX)
    gl.blendFunc(gl.ONE, gl.ZERO)
    gl.enable(gl.DEPTH_TEST)
    // Opaque shapes first, so hidden fur can fail the depth test early.
    gl.uniform1i(part, 3)
    // The forelegs and folded coats hide all nine toe and pad meshes.
    const pieces = frame.openPaws ? 11 : 2
    gl.uniform1i(at.pieces, pieces)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 98, 2 * pieces * 24)
    if (frame.lids[0] < 1 || frame.lids[1] < 1) {
      gl.uniform1i(part, 2)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 194, 96)
    }
    gl.uniform1i(part, 0)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 386, 96)
    gl.uniform1i(part, 1)
    // Spend part of the coat budget on longer, jointed hairs.
    const strands = Math.min(125000, canvas.width * 110)
    gl.drawArrays(gl.TRIANGLES, 0, strands * 3)
    gl.uniform1i(part, 5)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 5, Math.floor(strands / 12))
    gl.uniform1i(part, 4)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 5, 2 * Math.floor(strands / 7))
    gl.uniform1i(part, 6)
    // Premultiply the coat and lay the shadows under its soft edge.
    gl.disable(gl.DEPTH_TEST)
    gl.blendEquation(gl.FUNC_ADD)
    gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.ONE)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * EDGE_POINTS)
  }
}
