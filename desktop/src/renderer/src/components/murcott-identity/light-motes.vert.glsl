// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding_light.metal
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
// The same sums written in GLSL; the #version line is put on when it is compiled.
precision highp float;
precision highp int;
uniform vec4 uTime;    // seconds into the hint, seconds into the shock, shock begun, how much still shows
uniform vec4 uGain;    // rainbow, fringe, ripple fringe, the arc's radius at its largest (screen heights)
uniform vec4 uRidge;   // how far up the ridge runs, its width, its bow, the screen's width over its height
uniform vec4 uMotes;   // how long the hint lasts (s), how strong they are, how big, how many are born a second
uniform float uSoft;   // how soft the arc is
uniform vec3 uGlowAt;  // the three glows: how far down the screen each one's middle is (screen heights)
uniform vec3 uGlowLit; // how strong each is
out vec2 uv;
out vec4 tint;

float sat(float x) { return clamp(x, 0., 1.); }
vec3 sat(vec3 x) { return clamp(x, 0., 1.); }

// The opening's one spring (mass 2, damping 50, stiffness 300), begun at `begin` and run at `pace`.
float ca(float t, float begin, float pace) {
  float l = max(t-begin, 0.)*.7*pace;
  return sat(1.-3.*exp(-10.*l)+2.*exp(-15.*l));
}

float caLoose(float t, float begin, float pace) {
  float l = max(t-begin, 0.)*.7*pace;
  return 1.-exp(-3.*l)*(cos(11.87434*l)+.252646*sin(11.87434*l));
}

// One of 2^32 evenly spread numbers in 0..1 for `seed`.
float chance(uint seed) {
  uint t = seed+0x6D2B79F5u;
  t = (t^(t>>15))*(t|1u);
  t ^= t+(t^(t>>7))*(t|61u);
  return float(t^(t>>14))/4294967296.;
}

// The motes: `motes.w` are born a second and each lives 5; instance `i` is the i-th of those
// that could be alive now. Where one is follows from its birth alone: it is walked from there to now, 30 steps a
// second, pushed off a point near the foot of the screen before the hint, drawn to it through the hint, and thrown
// from it once the shock begins.
void main() {
  int id = gl_VertexID, i = gl_InstanceID;
  gl_Position = vec4(2., 2., 0., 1.);
  uv = vec2(0.);
  tint = vec4(0.);
  float ht = uTime.x, st = uTime.y, on = uTime.z;
  float begun = uMotes.x, now = ht+st;
  float rate = uMotes.w;
  int k = int(ceil((now-5.)*rate))+int(i);
  float birth = float(k)/rate, age = now-birth;
  if (age <= 0. || age >= 5.) return;
  float seen = ca(ht, .3, 1.2);
  if (on > 0.) seen = (seen+(1.-seen)*ca(st, 0., 1.))*(1.-ca(st, 1.595, 1.));
  float soft = mix(5., .25, ca(ht, .055, .5))+1.75*ca(st, .11, .616)*on;
  float base_gain = seen*uMotes.y*uTime.w/(1.+soft*.6);
  if (base_gain < .003) return;
  uint seed = uint(k)*1013904223u;
  vec2 p = vec2(576.41, 1803.44)+(vec2(chance(seed), chance(seed+1u))-.5)*vec2(1275.12, 757.68);
  vec2 v = vec2(0.);
  float t = birth;
  for (int n = 0; n < 76 && t < now-1e-6; n++) {
    float dt = min(1./15., now-t);
    float stiff = t < 0. ? -2. : (t < begun ? 2.5 : -50.);
    vec2 to = vec2(554.85, 2327.08)-p;
    float pull = stiff*max(1.-(length(to)+1e-4)/1084.16, 0.)*.16;
    v += pull*to*dt;
    p += v*dt;
    t += dt;
  }
  float life = age/5.;
  float alpha = life < .0486 ? life/.0486 : (life > .957 ? (1.-life)/.043 : 1.);
  alpha *= 1.+(chance(seed+2u)-.5)*.4;
  float lit = .38+max(1.-length(p-vec2(533.29, 2348.63))/924., 0.);
  alpha *= min(lit, 1.)*base_gain;
  if (alpha < .004) return;
  float size = 20.*max(.15+(chance(seed+3u)-.5)*.5, .02)*3.08*(1.+soft*.35)*uMotes.z;
  p.y += 94.*ca(st, 0., 1.)*on;
  vec2 corner = vec2(id == 1 || id == 2 || id == 4 ? 1. : 0., id == 2 || id == 4 || id == 5 ? 1. : 0.);
  // (the page is as tall as the screen: a size on it is that many 2556ths of the height, whatever the width)
  vec2 at = vec2(p.x/1179., p.y/2556.)+(corner-.5)*max(size/2556., .0011)*vec2(1./uRidge.w, 1.);
  gl_Position = vec4(at.x*2.-1., 1.-at.y*2., 0., 1.);
  uv = corner*2.-1.;
  tint = vec4((1.+(vec3(chance(seed+4u), chance(seed+5u), chance(seed+6u))-.5))*lit, alpha);
}
