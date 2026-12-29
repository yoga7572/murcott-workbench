// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding_light.pion
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import { compileProgram } from './compile-program'
import lightVertex from './light.vert.glsl?raw'
import lightFragment from './light.frag.glsl?raw'
import motesVertex from './light-motes.vert.glsl?raw'
import motesFragment from './light-motes.frag.glsl?raw'
import { mix, openingPhase, openingSpring, TUNE } from './opening-tune'

type Uniforms = Record<'uTime' | 'uGain' | 'uRidge' | 'uMotes' | 'uGlowAt' | 'uGlowLit', number[]>

/** The light `ms` into the opening, `show` (0..1) of it, on a screen `aspect` as wide as it is tall. */
export function lightUniforms(ms: number, show: number, aspect: number): Uniforms {
  const { hint, shock } = openingPhase(ms)
  const on = shock > 0 ? 1 : 0
  const down = 0.666 * openingSpring(shock, 0, 0.3) * on
  const lit = show * TUNE.GLOW
  return {
    uTime: [hint, shock, on, show],
    uGain: [
      TUNE.RAINBOW,
      TUNE.CHROMA * TUNE.REFRACT * 0.4,
      TUNE.CHROMA * TUNE.RECOIL * 0.2,
      TUNE.RAINBOW_R
    ],
    uRidge: [TUNE.RIDGE_TO, TUNE.RIDGE_W, TUNE.CURVE, aspect],
    uMotes: [(TUNE.HINT_MS / 1000) * TUNE.SPEED, TUNE.MOTES, TUNE.MOTE_SIZE, TUNE.MOTE_RATE],
    // One swelling at the screen's foot with the hint, a smaller one in it, and one riding up behind the ridge.
    uGlowAt: [1 + down, 0.99 + down, mix(1.12, 0.615, openingSpring(shock, 0.105, 0.828) * on)],
    uGlowLit: [
      0.42 * openingSpring(hint, 0, 0.76) * lit,
      0.75 * openingSpring(hint, 0, 0.592) * lit,
      0.63 * (1 - openingSpring(shock, 0.105, 0.808)) * on * lit
    ]
  }
}

export type OpeningLight = { draw: (ms: number, show: number) => void; dispose: () => void }

/** The opening's coloured light on `canvas`, laid over the whole scene. Null without WebGL2. */
export function openingLight(canvas: HTMLCanvasElement): OpeningLight | null {
  canvas.width = 768
  canvas.height = 480
  const gl = canvas.getContext('webgl2', { depth: false, powerPreference: 'low-power' })
  const light = gl && compileProgram(gl, lightVertex, lightFragment)
  const motes = gl && compileProgram(gl, motesVertex, motesFragment)
  if (!gl || !light || !motes) {
    return null
  }
  const set = (program: WebGLProgram, values: Uniforms): void => {
    gl.useProgram(program)
    gl.uniform1f(gl.getUniformLocation(program, 'uSoft'), TUNE.RAINBOW_SOFT)
    for (const [name, value] of Object.entries(values)) {
      const at = gl.getUniformLocation(program, name)
      if (value.length === 3) {
        gl.uniform3fv(at, value)
      } else {
        gl.uniform4fv(at, value)
      }
    }
  }
  return {
    draw: (ms, show) => {
      gl.clear(gl.COLOR_BUFFER_BIT)
      if (show <= 0.001 || ms < 0) {
        return
      }
      const values = lightUniforms(ms, show, canvas.clientWidth / Math.max(1, canvas.clientHeight))
      gl.disable(gl.BLEND)
      set(light, values)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      set(motes, values)
      // All that can be alive at once: five seconds' worth.
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, TUNE.MOTE_RATE * 5 + 2)
    },
    dispose: () => gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
