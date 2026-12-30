// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7, site/public/cat.js
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
// The mesh dimensions match the opening's Metal grids. The #version line is put on when compiled.
precision highp float;
uniform highp int part; // head, coat, eyes, paw, paw fur, guard hairs, contact shadows
uniform float edgeY[33];
uniform vec2 entrance; // head rise and extra lift to clear the ledge
uniform float scaleY;
uniform vec3 pose; // tilt, turn, lift
uniform float pet;
uniform vec4 stroke; // fingertip xy, displacement since the coat last caught up
uniform vec2 ears, sway, headShift;
uniform vec4 paws[2]; // wrist xy, reach and uncurl
uniform vec2 rimTilt;
uniform vec2 mood, lids; // curiosity, focus and the two eyelids
uniform float pixel; // one canvas pixel, in head radii
uniform int pieces; // paw meshes to draw
out vec3 normal, local;
out vec2 eyelid;
out float strand, innerEar, shade, backlight, lift;
flat out int piece;
const float pi = 3.14159265;
float lidHeight(float x) {
  return .245-.3*x*x+.09*x;
}

mat2 rotate(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c,s,-s,c);
}

vec3 toWorld(vec3 p) {
  p.xy = rotate(pose.x) * p.xy;
  p.xz = rotate(-pose.y) * p.xz;
  p.yz = rotate(-pose.z) * p.yz;
  return p;
}

// Longitude starts at the forehead. Pull two rounded points out of
// the same ellipsoid so there is no seam where the ears swivel.
void sculpt(vec2 uv, out vec3 p, out vec3 n, out float ear) {
  vec2 s = sin(uv), c = cos(uv);
  p = vec3(s.x*c.y, .81*c.x*c.y, .74*s.y);
  float side = sign(uv.x);
  float flick = side < 0. ? ears.x : ears.y;
  vec3 tip = vec3(side*(.066 + flick), .58 - .4*flick, -.05);
  vec2 span = vec2(.48, .56);
  vec2 d = vec2(abs(uv.x)-.72, uv.y) / span;
  float h = max(0., 1.-dot(d,d));
  ear = h*h*(1.86-.86*h);
  p += tip*ear;

  // Differentiate the surface once at each root, including the bend of
  // the ear. Both the light and the comb follow its changing slope.
  vec2 slope = -2.*d/span * h*(3.72-2.58*h);
  vec3 da = vec3(c.x*c.y, -.81*s.x*c.y, 0.) + tip*slope.x*side;
  vec3 db = vec3(-s.x*s.y, -.81*c.x*s.y, .74*c.y) + tip*slope.y;
  // A shallow hollow, just on the front of each ear.
  vec2 hollow = vec2(.23,.16);
  vec2 v = vec2(abs(uv.x)-.73, uv.y-.325)/hollow;
  float cup = max(0.,1.-dot(v,v));
  innerEar = cup*cup;
  p.z -= .11*innerEar;
  da.z += .44*cup*v.x*side/hollow.x;
  db.z += .44*cup*v.y/hollow.y;
  n = abs(uv.y) > 1.56 ? vec3(0.,0.,sign(uv.y)) : normalize(cross(db,da));
}

// Stable per-strand variation; the coat rotates with the head.
vec3 random3(float id) {
  vec3 p = fract(id * vec3(.1031,.11369,.13787));
  p += dot(p,p.yxz+19.19);
  return fract((p.xxy+p.yxx)*p.zyx);
}

// The brow fans out from the bridge of the nose, the cheeks sweep
// down and the ears have their own nap running towards each tip.
vec3 comb(vec3 p, vec3 n, float ear, vec3 jitter) {
  vec2 flow = vec2(3.*p.x, 4.*(p.y-.24) - 1.65*abs(p.x));
  vec2 tuft = vec2(3.*(.79*sign(p.x)-p.x), 1.);
  flow = mix(normalize(flow), tuft, smoothstep(.025,.46,ear));
  float wave = sin(dot(p,vec3(22.,16.,11.))) + .7*sin(dot(p,vec3(47.,-32.,23.)));
  float lock = sin(dot(p,vec3(96.,67.,-58.)) + 1.4*wave);
  flow = rotate(.20*wave + .18*lock + .54*(jitter.x-.5)) * flow;
  vec3 brush = vec3(flow, -.44);
  vec3 tangent = brush - dot(brush,n)*n;
  return tangent + n*(.31 + .27*jitter.y + .14*lock);
}

// Comb the coat in the moving frame of the foreleg and each digit.
vec3 nap, surface;
float pile, overhang;

// One continuous coat. Three short partings start at the contact
// edge and disappear into the uninterrupted back of the paw.
void foldToes(inout vec3 p, float fold, float side, float lift, float rest) {
  float x = p.x + side*.002;
  float seam = abs(x) < .066 ? 0. : sign(x)*.131;
  float d = x-seam*(1.-.32*p.y);
  float q = d/.031;
  float valley = 1./(1.+q*q);
  float tip = 1.-smoothstep(-.04,.073,p.y);
  float split = fold*tip*valley;
  // Indent each cleft in depth. Lift the contact edge just a little.
  vec2 cut = vec2(.011,-.050);
  normal.x += 2.*q*valley*split*dot(normal.yz,cut)/.031;
  p.yz += cut*split;
  p.y += .045*fold-(.026+.007*side)*rest+.112*lift;
  p.z += .067*fold+.075*lift*local.y;
  shade *= 1.-.85*fold*tip/(1.+d*d*14000.);
  nap = mix(nap,vec3(3.3*x-.32*split*q,-1.12,.45),fold);
  pile *= 1.-fold*(.15+.60*tip+.13*smoothstep(.64,.99,abs(local.x)));
}

float folded(float open) {
  return 1.-smoothstep(.035,.86,open);
}

float tucked(float open) {
  return 1.-smoothstep(.07,.62,open);
}

vec3 pawSurface(vec2 uv, int index, int hand) {
  vec4 paw = paws[hand];
  float side = hand == 0 ? -1. : 1.;
  float reach = clamp(paw.z, 0., 1.);
  float open = clamp(paw.w, 0., 1.);
  float fold = folded(open);
  overhang = index == 1 ? fold : float(index >= 2 && index != 6);
  float size = 1.15+.02*reach;
  float roll = (side*.79-paw.x)*.84 + side*.26*reach;
  roll += rimTilt[hand]*(1.-smoothstep(0.,.85,reach));
  float turn = side*(.05+.29*reach);
  float flip = .79-.63*open;
  vec3 heel = vec3(0.,.025,.064+.092*smoothstep(.025,.61,open));
  vec3 heelRadius = vec3(.097,.076,.039);
  vec3 bean = vec3(.039,.047,.026);
  vec2 axis = rotate(roll)*vec2(0.,1.);
  vec3 wrist = vec3(paw.xy,1.+.07*reach);
  float angle = 2.*pi*uv.x;
  vec3 palm = vec3(.218+.013*open,.197+.04*open,.154+.012*open);
  nap = vec3(0.,1.,0.);
  pile = 1.;
  if (index <= 1) {
    // Roll the coat up as the toes spread and the pads come forward.
    float lift = fold*smoothstep(0.,.68,open);
    float rest = fold*(1.-smoothstep(0.,.85,reach));
    vec3 radius = palm;
    float lat = index == 0 ? 0. : (uv.y*2.-1.)*pi*.5;
    if (index == 1) {
      angle = mix(-.58,pi+.58,uv.x);
      radius = mix(palm,vec3(.215,.15+.032*rest,.175),fold);
      radius.y -= .112*lift;
    }
    local = vec3(cos(angle)*cos(lat),sin(lat),sin(angle)*cos(lat));
    vec2 slope = vec2(0.);
    float height = palm.y*local.y;
    if (index == 0) {
      float t = uv.y;
      vec2 base = vec2(side*.78,-.59);
      vec2 bend = paw.xy - axis*.205;
      vec2 a = mix(base,bend,t), b = mix(bend,paw.xy,t);
      wrist.xy = mix(a,b,t);
      axis = normalize(b-a);
      // The foreleg keeps its girth when the toes spread. Blend
      // into the wrist without pinching the middle of the limb.
      vec2 foreleg = vec2(.25,.19);
      float along = smoothstep(0.,1.,t);
      vec2 wristRadius = palm.xz*(1.-.09*fold);
      radius.xz = mix(foreleg,wristRadius,along);
      slope = (wristRadius-foreleg)*3.*t*(1.-t)*size/length(b-a);
      height = -length(wrist.xy-paw.xy)/size;
      turn *= along;
    }
    vec3 v = local*radius;
    normal = local/radius;
    if (index == 1 && local.y < 0.) {
      // A little flattening where the toes bear weight. Retain more
      // of the arc at the shorter outer toes.
      float pressure = .62*rest;
      radius.y = mix(radius.y,.078,rest);
      v.y = radius.y*local.y;
      v.xz *= sqrt(1.+pressure*local.y*local.y);
      normal.xz = v.xz/(radius.xz*radius.xz);
      normal.y = local.y*(1.-pressure+2.*pressure*local.y*local.y)/radius.y;
    }
    normal.y -= dot(local.xz*slope,normal.xz);
    normal = normalize(normal);
    // The short coat under the heel follows its moving footprint.
    float rim = length(vec2(v.x,height-(rotate(flip)*heel.yz).x)/heelRadius.xy);
    float contact = smoothstep(.13,.43,open)*smoothstep(.1,.63,local.z);
    local.y = height/palm.y;
    shade = 1.-.27*contact*(1.-smoothstep(.85,1.35,rim));
    pile *= 1.-contact*(1.-smoothstep(.76,1.32,rim));
    nap.x = 2.6*v.x;
    nap.y *= 1.-.72*contact*(1.-smoothstep(1.,1.47,rim));
    pile *= 1.-.52*smoothstep(.6,1.,local.y)*open;
    backlight = .74;
    if (index == 1 && fold > 0.) {
      foldToes(v,fold,side,lift,rest);
      normal = normalize(normal);
      backlight *= 1.-fold*(1.-smoothstep(-.38,.86,local.y));
    }
    v.xz = rotate(turn)*v.xz;
    normal.xz = rotate(turn)*normal.xz;
    nap.xz = rotate(turn)*nap.xz;
    mat2 frame = mat2(axis.y,-axis.x,axis);
    v.xy = frame*v.xy;
    normal.xy = frame*normal.xy;
    surface = normal;
    nap.xy = frame*nap.xy;
    return wrist + size*v;
  }

  float lat = (uv.y-.5)*pi;
  local = vec3(cos(angle)*cos(lat),sin(angle)*cos(lat),sin(lat));
  bool pad = index > 5;
  int toe = (index-1)%5;
  vec3 radii = heelRadius;
  vec3 offset = heel;
  float fan = 0., curl = 0., padLift = 0., bank = 0., tuck = 0.;
  if (toe > 0) {
    float digit = float(toe)-2.5;
    float outer = abs(digit)-.5;
    float spread = digit*side;
    radii = pad ? bean : vec3(.084+.012*open,.087+.01*open,.087);
    float scale = 1.-.059*outer-.015*spread;
    radii *= scale;
    // Short, overlapping knuckles lie on one arc. Let the outer
    // pair roll around the sides as the toes uncurl.
    offset = vec3(digit*(.08-.005*open),.154-.037*outer,.053+.031*open);
    offset.y -= (.024+.012*outer)*open+.009*sign(spread)*reach;
    offset.z -= (.008*outer+.005*spread)*open;
    fan = -digit*(.09+.4*open);
    offset.xy += rotate(fan)*vec2(0.,.076*open);
    curl = mix(1.65+.11*outer+.055*spread,.064+.12*outer+.04*spread,open);
    bank = -digit*(.047+.088*outer)*open;
    tuck = .078-.044*outer;
    padLift = .079*scale;
  }
  vec3 v = local*radii;
  normal = normalize(local/radii);
  if (index == 6) {
    // One soft pad. A broad triangular base with a shallow split
    // at the top and three rounded lobes across the heel. Attenuate
    // both harmonics towards the crown, including their slopes.
    vec2 q = local.xy;
    float x = q.x*q.x, y = q.y*q.y;
    float s = 1.+.064*q.y*(y-3.*x) - .048*q.y*(y*y-10.*x*y+5.*x*x);
    vec2 ds = .064*vec2(-6.*q.x*q.y,3.*(y-x))
            - .048*vec2(20.*q.x*q.y*(x-y),5.*(x*x-6.*x*y+y*y));
    v.xy *= s;
    normal = normalize(vec3((q-ds*dot(q,q)/(s+dot(q,ds)))/s,local.z)/radii);
    float cleft = .01*exp(-1350.*v.x*v.x)*max(0.,v.y/.076);
    v.y -= cleft;
    normal.x -= 2700.*v.x*cleft*normal.y;
  } else if (pad) {
    // The soft pad sits partway inside its toe, broadest at its base.
    v.x *= 1.-.07*local.y;
    normal.y += .057*local.x*normal.x;
    v.y -= .014*open;
    v.z += padLift;
  } else {
    // Keep the entire crown round. Only widen the underside where
    // the digit merges with the palm.
    float base = max(-local.y,0.);
    v.x *= 1.+.16*base*base*open;
    normal.y += .32*base*local.x*normal.x*open;
    float rim = length((v.xy+vec2(0.,.014*open))/(bean.xy*radii.z/.087));
    float front = smoothstep(.18,.54,local.z);
    pile *= 1.-front*(1.-smoothstep(.71,1.28,rim));
    nap.xy = mix(nap.xy,local.xy,.83*front*(1.-smoothstep(1.17,1.67,rim)));
    shade = 1.-.23*front*(1.-smoothstep(.88,1.4,rim));
  }
  if (pad && part == 4) {
    // Tiny tufts grow up around the contact line, then lean over
    // the very edge of the skin. Follow the pad through the curl.
    vec2 rim = normalize(normal.xy);
    v.xy += rim*.004;
    v.z -= .007;
    nap = vec3(-rim*(.44+.12*rim.y),1.);
    normal = normalize(vec3(-rim*.28,1.));
    shade = .96;
  }
  v.xz = rotate(bank)*v.xz;
  normal.xz = rotate(bank)*normal.xz;
  nap.xz = rotate(bank)*nap.xz;
  v.yz = rotate(curl)*v.yz;
  normal.yz = rotate(curl)*normal.yz;
  nap.yz = rotate(curl)*nap.yz;
  v.xy = rotate(fan)*v.xy;
  normal.xy = rotate(fan)*normal.xy;
  nap.xy = rotate(fan)*nap.xy;
  v += offset;
  v.yz = rotate(flip)*v.yz;
  // Curl the ends forward and down around the lip. The wrist stays
  // behind it. Apply the same motion to pads, skin and hair roots.
  if (toe > 0) v.yz += vec2(-tuck,.017)*(1.-open);
  normal.yz = rotate(flip)*normal.yz;
  surface = normalize(normal);
  nap.yz = rotate(flip)*nap.yz;
  if (!pad) {
    // The palm blocks the sunset when the toes curl over it.
    backlight = (.09+.7*open)*smoothstep(-.45,.48,local.y);
    // Round the junction of each toe with the palm. As the toe
    // sinks into the palm, match its surface, light and fur flow.
    vec3 q = v/palm;
    vec3 gradient = q/palm;
    float gap = (dot(q,q)-1.)/max(.01,2.*length(gradient));
    float root = max(1.-smoothstep(-.03,.089,gap),smoothstep(.08,.78,-local.y))*open;
    vec3 up = normalize(gradient);
    float blend = clamp(.048-gap,0.,.086);
    v += up*(open*blend*blend/(4.*.048));
    normal = normalize(mix(normal,up,root));
    nap = mix(nap,vec3(2.6*v.x,1.,0.),root*.8);
    // Hair lies over the dome. The longest tufts are in the folds.
    float crown = smoothstep(.13,.94,local.y);
    pile *= 1.-.24*smoothstep(.42,.94,abs(local.x));
    nap *= 1.-.56*crown;
    pile *= 1.-.28*crown;
    shade = mix(shade,1.,root);
    // Keep the knuckles under a common nap until the toes fan out.
    float joined = (1.-smoothstep(.50,.93,open))*smoothstep(.13,.68,local.y);
    normal = normalize(mix(normal,up,.62*joined));
    nap = mix(nap,vec3(1.6*v.x,-.83,.52),joined);
    pile += .4*joined;
  }
  // The individual digits and pads emerge as the folded coat lifts.
  float hidden = tucked(open);
  v = mix(v, v*vec3(.8,.65,.46)+vec3(0.,.037,.04),hidden);
  pile *= 1.-hidden;
  v.xz = rotate(turn)*v.xz;
  normal.xz = rotate(turn)*normal.xz;
  surface.xz = rotate(turn)*surface.xz;
  nap.xz = rotate(turn)*nap.xz;
  v.xy = rotate(roll)*v.xy;
  normal.xy = rotate(roll)*normal.xy;
  surface.xy = rotate(roll)*surface.xy;
  nap.xy = rotate(roll)*nap.xy;
  return wrist + size*v;
}

// Soft shadow cast by each paw onto the cheeks and eyes.
float shadow(vec2 p, vec2 wrist) {
  vec2 d = p - wrist - vec2(.03,-.025);
  return smoothstep(.15,.41,length(d));
}

void main() {
  vec3 p;
  eyelid = vec2(0.);
  strand = 0.;
  innerEar = 0.;
  shade = 1.;
  backlight = 0.;
  lift = 0.;
  piece = 0;
  if (part == 6) {
    // A narrow strip on the paper carries both soft contact shadows
    // and reaches every soft edge, to premultiply it.
    int i = gl_VertexID/2;
    float x = (2.*float(i)/32.-1.)*1.18;
    float y = edgeY[i]+(gl_VertexID%2 == 0 ? 2.*pixel : -.27);
    local = vec3(x,y,0.);
    gl_Position = vec4(x/1.18,1.+(y-1.6775)*scaleY,0.,1.);
    return;
  } else if (part == 3) {
    // The foreleg comes last. Its soft end can pass in front of the toes.
    piece = (gl_InstanceID/24+1)%pieces;
    vec2 uv = vec2(float(gl_VertexID/2)/24.,
                   float(gl_InstanceID/2%12 + gl_VertexID%2)/12.);
    p = pawSurface(uv,piece,gl_InstanceID%2);
  } else if (part == 4) {
    int id = gl_InstanceID/2;
    piece = id%12;
    if (piece >= 10) piece = 6+max(0,(id/12)%6-1);
    else if (piece > 5) piece = piece%2;
    vec3 seed = random3(float(id));
    // Reuse the hidden pads' and toes' strands on the folded coat.
    float open = paws[gl_InstanceID%2].w;
    if (piece >= 2 && fract(float(id)*.618034) < tucked(open)) piece = 1;
    vec2 uv = seed.xy;
    if (piece == 0) uv.y = sqrt(uv.y);
    else if (piece == 1) uv.y = .5+asin(mix(uv.y,2.*uv.y-1.,folded(open)))/pi;
    else if (piece >= 6) uv.y = .47+.145*uv.y;
    else uv.y = acos(1.-2.*uv.y)/pi;
    p = pawSurface(uv,piece,gl_InstanceID%2);
    vec3 jitter = random3(float(id)+32768.);
    // Dense down and a few fine, longer hairs. Curl the tips in
    // small groups, keeping the roots fixed while the paw rolls.
    float wave = sin(dot(local,vec3(8.,6.,-5.)));
    float lock = sin(dot(local,vec3(18.,-11.,-9.))+1.8*wave);
    float guard = pow(seed.z,4.);
    float t = float(gl_VertexID/2)*.5;
    vec3 brush = nap;
    brush.xy = rotate(.23*wave+.21*lock+.64*(jitter.x-.5))*brush.xy;
    vec3 growth = brush+surface*(.38+.31*jitter.y+.085*lock-dot(brush,surface));
    float crest = piece == 1 ? smoothstep(.70,.99,local.y)*folded(open) : 0.;
    growth.xy += vec2(.21*lock,-.25+.19*crest)*t*(.42+guard);
    float len = pile*(.031+.058*guard);
    if (piece >= 6) {
      growth = brush;
      growth.xy += .31*(jitter.xy-.5)*t;
      len = .009+.017*seed.z;
    }
    vec2 width = normalize(vec2(-growth.y,growth.x))*(piece >= 6 ? .00085 : mix(.0014,.00081,guard));
    p += growth*len*t;
    p.xy += (gl_VertexID%2 == 0 ? width : -width)*(1.-t);
    strand = (jitter.z-.5)*.6-.29+t*(.84+.36*guard)+.09*wave;
    normal = normalize(normal+growth*(.18*guard+.11*(jitter.z-.5)));
  } else if (part == 2) {
    piece = gl_InstanceID%2;
    float angle = float(gl_VertexID/2) * pi / 24.;
    float lat = float(gl_InstanceID/2 + gl_VertexID%2) * pi/24. - pi*.5;
    local = vec3(cos(angle)*cos(lat), sin(angle)*cos(lat), sin(lat));
    vec3 radii = vec3(.34, .321, .252);
    vec3 center = vec3(.344, .178, .641);
    if (piece == 0) center.x = -center.x;
    vec3 offset = toWorld(local*radii);
    p = toWorld(center) + offset;
    normal = toWorld(local/radii);
    // Project the eyelids in the camera plane so they cover the
    // far side of the globe as well, even on a sharp turn.
    local.xy = rotate(-pose.x)*offset.xy/radii.xy;
  } else {
    vec2 uv;
    bool wispy = part == 5;
    int root = wispy ? gl_InstanceID+200000 : gl_VertexID/3;
    float id = float(root);
    vec3 seed = random3(id);
    if (part != 0) {
      uv = vec2((seed.x-.5)*4.4, seed.y*1.87-.4);
      // Extra roots on the stretched surfaces of the ears.
      if (root%4 == 0) {
        uv = vec2(.72+(seed.x-.5)*.92, seed.y*.91-.36);
        if (root%8 == 0) uv.x = -uv.x;
      }
    } else {
      uv = vec2(float(gl_VertexID/2)/48. - 1.,
                float(gl_InstanceID + gl_VertexID%2)/48. - .5) * pi;
    }
    vec3 n;
    float ear;
    sculpt(uv, local, n, ear);
    normal = toWorld(n);
    p = toWorld(local);
    // As the eye closes, the short facial coat rolls over the globe.
    // Use the same projection and crease as the aperture below.
    float shut = local.x < 0. ? lids.x : lids.y;
    float lid = 0.;
    if (shut > 0. && local.z > 0.) {
      float side = local.x < 0. ? -1. : 1.;
      vec3 center = vec3(.344, .178, .641);
      center.x *= side;
      vec2 v = rotate(-pose.x)*(p.xy-toWorld(center).xy)/vec2(.34,.321);
      v.y -= lidHeight(side*v.x)*shut;
      lid = shut*smoothstep(.01,.15,abs(local.x))*(1.-smoothstep(.02,1.1,dot(v,v)));
      float cheek = lid*exp(-6.*(v.y+.34)*(v.y+.34));
      float fold = lid*exp(-87.*v.y*v.y);
      p.z += .086*lid+.056*cheek-.023*fold;
      vec2 slope = lid*v*vec2(.9,.86);
      slope.y += 2.15*cheek*(v.y+.34)-12.*v.y*fold;
      normal = normalize(normal+vec3(rotate(pose.x)*slope,0.));
      eyelid = vec2(lid, v.y);
    }
    // Press the skin and the roots together. The tips part around
    // the fingertip and lie down along the short wake of the stroke.
    float pressure = 0.;
    vec2 brush = vec2(0.);
    if (pet > 0.) {
      vec2 d = p.xy - stroke.xy;
      vec2 trail = stroke.zw;
      float along = clamp(-dot(d,trail)/(.001+dot(trail,trail)),0.,1.);
      vec2 r = (d+trail*along)*vec2(3.45,4.);
      float falloff = max(0.,1.-dot(r,r));
      float weight = pet*(1.-.57*along)*falloff;
      pressure = weight*falloff;
      p -= normal*(.046*pressure);
      normal = normalize(normal-vec3(.63*weight*r,0.));
      brush = (1.25*r+5.6*trail-vec2(0.,.19))*weight;
    }
    if (part != 0) {
      vec3 jitter = random3(id+8192.);
      vec3 growth = toWorld(comb(local,n,ear,jitter));
      float socket = length(vec3(abs(local.x),local.yz) - vec3(.344, .178, .641));
      // Short pile uses one triangle. Longer locks have a joint midway
      // up the shaft, so the root stays planted when the tip trails.
      float guard = wispy ? .82+.6*seed.z : seed.z*seed.z*seed.z;
      float hairLength = (.026+.064*guard)*max(smoothstep(.315,.408,socket),.75*lid);
      if (lid > 0.) {
        vec2 fan = vec2(.8*sign(local.x),-.06+.74*(jitter.y-.5));
        growth.xy = mix(growth.xy,fan,.74*lid);
        growth += normal*max(0.,.34-dot(normal,growth));
      }
      hairLength *= 1.-.36*innerEar;
      int corner = wispy ? gl_VertexID : gl_VertexID%3;
      float t = wispy ? float(corner/2)*.5 : float(corner/2);
      vec2 drag = vec2(sway.x*(.55+p.y),sway.y-sway.x*p.x);
      drag *= (.22+.78*guard)*(.72+.52*jitter.x);
      if (wispy) drag += vec2((jitter.y-.5)*.47,-.19);
      growth.xy += drag*t;
      if (pressure > 0.) {
        growth.xy = growth.xy*(1.-.36*pressure) + brush*(.66+.34*t);
        // Keep the comb tangent to the dent, with enough loft that
        // even the shortest hairs stay above the displaced skin.
        float loft = .28+.22*jitter.y-.14*pressure;
        growth += normal*max(0.,loft-dot(normal,growth));
      }
      vec2 width = normalize(vec2(-growth.y, growth.x))*mix(.00153,.00088,min(guard,1.));
      p += growth*hairLength*t;
      p.xy += (corner%2 == 0 ? width : -width)*(1.-t);
      strand = (jitter.z-.5)*.75 - .5 + t*(.98 + guard*.25);
      normal = normalize(normal+growth*(.28*guard+.12*(jitter.z-.5)));
    }
    strand -= .24*pressure;
  }
  bool paw = part == 3 || part == 4;
  if (!paw) {
    p.xy += headShift;
    shade = min(shadow(p.xy,paws[0].xy), shadow(p.xy,paws[1].xy));
  }
  p.y += entrance.x + (paw ? entrance.y : 0.);
  // Only the digits pass in front, and only once they have lifted
  // above the rim on entry. The remaining silhouette follows the SVG.
  lift = paw ? .26*overhang*smoothstep(-.067,-.027,entrance.x) : 0.;
  gl_Position = vec4(p.x/1.18, 1.+(p.y-1.6775)*scaleY, -p.z*.62, 1.);
}
