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
in vec2 uv;
out vec4 color;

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

float erf_of(float x) {
  float x2 = x*x;
  return sign(x)*sqrt(1.-exp(-x2*(1.2732395+.147*x2)/(1.+.147*x2)));
}

// A white pill `ext` across and tall with its middle `mid` down the screen, as a Gaussian of deviation `soft` leaves
// it (all in screen heights): how much of it is at `p`.
float glow(vec2 p, vec2 ext, float mid, float soft) {
  float k = .70710678/soft;
  float reach = ext.x-.3*ext.y;
  return .25*(erf_of((reach-p.x)*k)+erf_of((reach+p.x)*k))*(erf_of((ext.y-(p.y-mid))*k)+erf_of((ext.y+(p.y-mid))*k));
}

// Blue through green and yellow to red, as `t` goes 0..1.
vec3 spectrum(float t) {
  t = sat(t);
  vec3 blue = vec3(.16,.30,1.), green = vec3(.20,.95,.55), gold = vec3(1.,.86,.22), red = vec3(1.,.22,.12);
  vec3 c = mix(blue, green, smoothstep(0., .36, t));
  c = mix(c, gold, smoothstep(.30, .62, t));
  return mix(c, red, smoothstep(.58, 1., t));
}

void main() {
  float st = uTime.y, on = uTime.z;
  vec3 light = vec3(0.);
  float dark = 0.;

  // The screen in its own heights: across from the middle, and down from the top.
  float wide = uRidge.w;
  vec2 p = vec2((uv.x-.5)*wide, uv.y);
  float grow = ca(st, .105, 1.)*on;
  float gone = ca(st, .15, .652)*on;
  float soften = ca(st, .25, 1.)*on;

  // The arc: part of a ring that swells from under the foot of the screen, its top climbing a quarter of the way up.
  // A phone shows so little of the ring that it reads as nearly level; over a screen this wide its bow shows whole.
  float radius = mix(.16, uGain.w, grow);
  vec2 centre = vec2(0., mix(1.022, .746, grow)+radius);
  vec2 from = p-centre;
  float d = length(from)-radius;
  float ends = (1.-smoothstep(.62, .97, abs(from.x)/radius))*step(from.y, 0.);
  float half_width = mix(.010, .019, soften)*uSoft;
  float band = exp(-(d/half_width)*(d/half_width))*ends;
  float halo = .30*exp(-(d/(half_width*3.2))*(d/(half_width*3.2)))*ends;
  float haze = .06*exp(-((d+.05)/.08)*((d+.05)/.08))*ends;
  // (red leads, on the outside of the ring; blue trails)
  vec3 hue = spectrum(.5+.5*d/half_width);
  light += (hue*(band+halo)*mix(.78, .52, soften)+haze)*(1.-gone)*on*uGain.x;

  // Its shadow: the same ring, a little behind and far softer.
  vec2 sfrom = p-vec2(0., mix(1.022, .640, ca(st, .105, 1.044)*on)+radius+.03);
  float sd = length(sfrom)-radius;
  dark += .30*exp(-(sd/.07)*(sd/.07))*(1.-smoothstep(.75, 1.1, abs(sfrom.x)/radius))*step(sfrom.y, 0.)*(1.-gone)*on*uGain.x;

  // The sheen: a wide low mound of colour, blue on top, gold through the middle, red beneath.
  vec2 hp = vec2(p.x/(.62*wide), (p.y-mix(.702, .486, ca(st, .26, 1.)*on))/.105);
  float mound = exp(-1.15*dot(hp, hp));
  light += spectrum(.5+.42*hp.y)*mound*.62*.5*ca(st, .105, 1.)*on*(1.-ca(st, .315, .5)*on)*uGain.x;

  // The fringes: where the ridge bends the desktop one way the light leans red, the other way blue.
  float x = (uv.x-.5)*2., y = 1.-uv.y;
  float q = (y-(mix(-.18, uRidge.x, ca(st, .105, 1.068)*on)+uRidge.z*x*x))/uRidge.y;
  float bend = -2.*q*exp(-q*q)*(1.-ca(st, .105, .46)*on)*on;
  float at = .12+.16*caLoose(st, .105, .70)*on+.035*ca(st, .105, .30)*on;
  float rq = (y-(at+.030*x*x))/.085;
  float ripple = -2.*rq*exp(-rq*rq)*ca(st, .105, 3.)*on;
  float lean = bend*uGain.y+ripple*uGain.z;
  light += (max(lean, 0.)*vec3(1., .26, .10)+max(-lean, 0.)*vec3(.10, .34, 1.))*.20;

  // Light this strong would only wash out over a pale desktop: it also covers what is under it, by as much as its
  // strongest colour, so the colour holds.
  light = sat(light*uTime.w);
  float cover = .8*max(light.r, max(light.g, light.b));
  float alpha = sat(dark*uTime.w);
  alpha = alpha+(1.-alpha)*cover;
  // The glows, over all of it: one swelling at the screen's foot with the hint, a smaller one in it, and one riding
  // up behind the ridge.
  float g = sat(glow(p, vec2(.31*wide, .10), uGlowAt.x, .07)*uGlowLit.x);
  g = g+(1.-g)*sat(glow(p, vec2(.17*wide, .06), uGlowAt.y, .04)*uGlowLit.y);
  g = g+(1.-g)*sat(glow(p, vec2(.55*wide, .11), uGlowAt.z, .09)*uGlowLit.z);
  color = vec4(light*(1.-g)+vec3(1., .984, .941)*g, alpha*(1.-g)+g);
}
