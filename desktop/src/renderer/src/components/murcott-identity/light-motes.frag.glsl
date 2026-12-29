// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding_light.metal
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
// The same sums written in GLSL; the #version line is put on when it is compiled.
precision highp float;
precision highp int;
in vec2 uv;
in vec4 tint;
out vec4 color;

float sat(float x) { return clamp(x, 0., 1.); }
vec3 sat(vec3 x) { return clamp(x, 0., 1.); }

// A mote: a soft round speck.
void main() {
  float a = exp(-3.6*dot(uv, uv))*tint.a;
  color = vec4(sat(tint.rgb)*a, a);
}
