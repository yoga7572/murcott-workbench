// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7, site/public/cat.js
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
// Unchanged but for its constants written in; the #version line is put on when it is compiled.
precision highp float;
uniform highp int part;
uniform vec2 look, mood, lids;
uniform float pet;
uniform vec4 paws[2];
uniform vec2 rimTilt;
uniform vec2 entrance;
uniform float edgeY[33];
uniform float pixel, height; // canvas pixel in head radii, canvas height
in vec3 normal, local;
in vec2 eyelid;
in float strand, innerEar, shade, backlight, lift;
flat in int piece;
out vec4 color;
float lidHeight(float x) {
  return .245-.3*x*x+.09*x;
}

vec3 coat(vec3 n) {
  float light = max(0., dot(n, vec3(-.54,.74,.4)));
  float rim = 1. - clamp(n.z,0.,1.);
  float socket = length(vec3(abs(local.x),local.yz) - vec3(.344, .178, .641));
  float occlusion = max(smoothstep(.28,.5,socket),local.x < 0. ? lids.x : lids.y);
  vec3 ink = vec3(.067,.049,.087) + vec3(.168,.157,.209)*light*light;
  ink += vec3(.32,.15,.1)*pow(max(0., .21-n.y),3.);
  ink += vec3(.12,.10,.26)*rim*rim;
  float edge = pow(rim,4.);
  vec3 sun = mix(vec3(1.,.39,.025),vec3(1.,.65,.16),clamp(n.y+.15,0.,1.));
  ink += sun * (edge*.84 + rim*rim*.31);
  ink *= mix(.46,1.,occlusion);
  // A little light comes through the thin velvet at the tips.
  float ear = smoothstep(.55,1.14,local.y)*smoothstep(.34,.59,abs(local.x));
  ink += ear*vec3(.048,.015,.019);
  ink = mix(ink, vec3(.24,.11,.16), innerEar*.63);
  if (eyelid.x > 0.) {
    float y = eyelid.y;
    float cheek = exp(-8.*(y+.31)*(y+.31));
    ink += vec3(.19,.14,.17)*cheek*eyelid.x;
    ink *= 1.-.94*smoothstep(0.,.7,eyelid.x)*exp(-156.*y*y);
  }
  return ink*(1.+strand*.60);
}

vec3 pawColor(vec3 n) {
  float key = max(0., dot(n, vec3(-.54,.74,.4)));
  float edge = 1.-clamp(n.z,0.,1.);
  if (part == 3 && piece >= 6) {
    // Soft, slightly mottled skin. The light stays in the sky as
    // the paw rotates. The crease around each pad stays in shadow.
    vec3 cell = fract(floor(local*(piece == 6 ? 65. : 29.))*.1031);
    cell += dot(cell,cell.yzx+33.33);
    float grain = fract((cell.x+cell.y)*cell.z);
    float crease = smoothstep(.13,.72,local.z);
    float fill = max(0.,dot(n,vec3(-.38,.52,.76)));
    vec3 rose = mix(vec3(.21,.105,.145),vec3(.77,.425,.395),.14+.5*key+.36*fill);
    rose += vec3(.13,.06,.046)*max(0.,-n.y);
    rose += vec3(.14,.1,.09)*pow(fill,12.)*(.6+.8*grain);
    return rose*(.57+.43*crease+.12*(grain-.5));
  }
  vec3 fur = vec3(.085,.062,.11) + vec3(.2,.175,.23)*key*key;
  if (piece == 1) {
    fur = vec3(.111,.073,.102) + vec3(.125,.114,.145)*key*key;
    fur += vec3(.070,.052,.075)*(.56+.44*n.z)*smoothstep(-1.,-.10,local.y);
    fur += vec3(.35,.17,.082)*edge*edge*smoothstep(-.66,.38,local.y);
  } else fur += vec3(.17,.075,.055)*max(0.,-n.y);
  // The longest guard hairs transmit a warm rim without turning
  // their individual tapered ends into white specks.
  vec3 rim = vec3(.94,.55,.29)*pow(edge,3.)*backlight;
  return (fur*(1.+strand*.66) + rim*(1.+strand*(piece == 1 ? .12 : .66)))*shade;
}

vec3 eye(vec3 n) {
  // The pupil is a patch on the globe. Let it foreshorten as it turns.
  vec2 focus = mix(look,vec2(look.x*.23,.16),pet);
  focus.x += (piece == 0 ? .075 : -.075)*mood.x;
  vec3 gaze = vec3(focus, sqrt(1.-dot(focus,focus)));
  vec3 sphere = normalize(n * vec3(1.,1.,.76));
  float radius = distance(sphere, gaze)/(1.+.2*mood.x+.045*mood.y);
  float pupil = 1.-smoothstep(.445,.46,radius);
  float fill = clamp(.38 + dot(n,vec3(-.3,.42,.46)),0.,1.);
  vec3 cream = mix(vec3(.97,.61,.22),vec3(1.,.961,.803),fill);
  cream += vec3(.05,.065,.11) * pow(max(0.,dot(n,normalize(vec3(-.5,.6,1.)))),8.);
  vec3 iris = vec3(.042,.024,.065) + vec3(.123,.09,.15)*smoothstep(.0,.9,n.y);
  iris += vec3(.25,.116,.04) * pow(min(1.,radius/.46),5.) * max(0.,focus.y-sphere.y);
  // A broad reflection of the sky and a thin amber bounce at the rim.
  vec2 r = (sphere.xy-focus)*vec2(1.,1.16);
  iris += vec3(.11,.09,.15)*smoothstep(.02,.38,r.y+.45*r.x*r.x);
  iris += vec3(.17,.07,.046)*smoothstep(.31,.415,radius)*smoothstep(.0,.38,-r.y);
  cream *= 1.-.14*pow(1.-clamp(n.z,0.,1.),2.);
  vec3 c = mix(cream, iris, pupil);
  vec2 reflection = (sphere.xy - focus*.7) * vec2(1.,1.2);
  reflection.y += .135*pet;
  float sparkle = length(reflection-vec2(-.1,.235));
  c += vec3(.95,.92,.84)*(1.-smoothstep(.061,.074,sparkle));
  c += vec3(.65,.64,.71)*(1.-smoothstep(.019,.030,length(reflection-vec2(.035,.285))));
  c += vec3(.29,.24,.24)*exp(-9.*sparkle);
  return c;
}

float contact(vec4 paw, float tilt) {
  vec2 d = local.xy-paw.xy-vec2(0.,entrance.x+entrance.y);
  d.y -= tilt*d.x;
  float x = d.x/.25;
  float crease = (abs(d.x)-step(.075,abs(d.x))*.15)/.030;
  float height = .019-.007*sign(paw.x)-.078*sqrt(max(0.,1.-x*x*.72))+.011/(1.+crease*crease);
  vec2 foot = vec2(max(0.,abs(d.x)-.180)/.066,(d.y-1.15*height)/.020);
  d = (d-vec2(.003,-.026))/vec2(.30,.105);
  return (.59*exp(-dot(foot,foot))+.36*exp(-2.1*dot(d,d)))*(1.-smoothstep(.02,.34,paw.z));
}

// Coverage of this pixel above the horizon. Measure it from the pixel
// itself, so every layer of skin and hair fades along the same line.
float aboveLedge() {
  vec2 p = vec2(gl_FragCoord.x*pixel-1.18,
                1.6775-(height-gl_FragCoord.y)*pixel);
  float u = clamp(p.x/1.18*.5+.5,0.,1.)*32.;
  int i = min(int(u),31);
  float rise = edgeY[i+1]-edgeY[i];
  float slope = rise*32./2.36;
  float gap = p.y+lift-edgeY[i]-rise*(u-float(i));
  return clamp(gap/(pixel*sqrt(1.+slope*slope))+.5,0.,1.);
}

void main() {
  if (part == 6) {
    float shadow = max(contact(paws[0],rimTilt.x),contact(paws[1],rimTilt.y));
    float a = min(.94,shadow)*smoothstep(-.067,-.027,entrance.x);
    a *= 1.-aboveLedge();
    color = vec4(vec3(.055,.026,.039)*a,a);
    return;
  }
  float cover = aboveLedge();
  if (cover <= 0.) discard;
  vec3 n = normalize(normal);
  if (part == 2) {
    // The lids move over the eye. Its pupil and catchlights keep
    // their shape and disappear behind the upper lid first.
    float shut = lids[piece];
    float arch = local.x*local.x;
    float seam = lidHeight(piece == 0 ? -local.x : local.x)*shut;
    float curve = max(0.,1.-arch*(1.+.36*shut));
    float aperture = 1.09*(1.-shut)*sqrt(curve);
    float top = seam + aperture*(1.-.125*mood.y);
    float bottom = seam - aperture;
    float gap = min(top-local.y,local.y-bottom);
    float feather = max(.012,fwidth(gap));
    if (gap <= 0.) discard;
    vec3 iris = eye(n);
    iris *= 1.-(.26+.58*shut)*(1.-smoothstep(0.,.15+.21*shut,top-local.y));
    iris = mix(vec3(.07,.049,.087),iris,smoothstep(0.,feather,gap));
    color = vec4(iris*mix(.63,1.,shade),1.);
  } else if (part == 3 || part == 4) {
    color = vec4(pawColor(n),1.);
  } else {
    color = vec4(coat(n)*mix(.51,1.,shade),1.);
  }
  color.a = cover;
}
