// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding_light.metal
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
// The same sums written in GLSL; the #version line is put on when it is compiled.
precision highp float;
precision highp int;
out vec2 uv;

void main() {
  int id = gl_VertexID;
  vec2 p = vec2(float((id << 1) & 2), float(id & 2));
  gl_Position = vec4(p*2.-1., 0., 1.);
  uv = vec2(p.x, 1.-p.y);
}
