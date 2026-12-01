import { EffectComposer, Bloom } from '@react-three/postprocessing';
import { Effect, EffectAttribute } from 'postprocessing';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { Color, Uniform, Vector2, Vector3, Vector4, type Texture } from 'three';
import { CHAPTER_TONES, bleedAt, finePointer, prefersReducedMotion, smoothScrolling, story, tickScroll } from '../scroll';
import { createFluid } from './fluid';

const linear = (hex: string) => { const c = new Color(hex); return new Vector3(c.r, c.g, c.b); };
const TONES = CHAPTER_TONES.map(linear);
// The light each chapter brings in with its bleed: argon, and neon orange for the agents.
const GLOWS = ['#5B86FF', '#5B86FF', '#5B86FF', '#5B86FF', '#FF5A36', '#5B86FF'].map(linear);

// Real liquid glass on the WebGL frame (the technique of the glass lens study), in two forms:
// - four panels under DOM elements (the nav, the contact card, the two copy tiles): inside each rounded rectangle the
//   scene is bent at the edges (refraction), split slightly by colour (dispersion) and tinted for legibility; the rim is
//   lit from the top left and, more, from the side the pointer is on, with a fainter back-light opposite; a soft shadow
//   falls below. The tiles and card carry no spectral band here: their colour rim is the CSS one, which moves round them.
// - the cursor lens: a glass droplet that trails the pointer on springs, magnifies and bends what is behind it,
//   stretches along fast moves and squashes on a press (desktop mouse only, never under reduced motion). Off for now:
//   the stir below is the one cursor effect.
// Under both, the frame itself (sceneAt): the pointer stirs a fluid (fluid.ts) and the frame is dragged along its flow,
// each colour a little differently, as if seen through disturbed water (nothing is painted: where the stir passes over
// empty dark it shows nothing, over the neon it bends it); and each chapter keeps its own dark, a new one
// bleeding up from below along a noise edge as its chapter scrolls in. Only dark pixels take the tone, so the neon keeps
// its light.
const FRAG = /* glsl */`
uniform vec4 uRect; uniform vec4 uRect2; uniform vec4 uRect3; uniform vec4 uRect4; uniform vec2 uRes; uniform float uTime;
uniform float uRadius; uniform float uRadius2; uniform float uRadius3; uniform float uRadius4;
uniform float uOn; uniform float uOn2; uniform float uOn3; uniform float uOn4;
uniform vec2 uPtr; uniform vec2 uLensC; uniform float uLensR; uniform vec2 uLensDir; uniform float uLensS; uniform float uLensOn;
uniform sampler2D uFlow; uniform vec2 uFlowTexel; uniform float uFlowOn;
uniform vec3 uInk; uniform vec3 uToneFrom; uniform vec3 uToneTo; uniform vec3 uToneGlow; uniform float uToneBleed;
float hash(vec2 p) { return fract(sin(dot(vec3(p, 1.0), vec3(37.1, 61.7, 12.4))) * 3758.5453123); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Each octave is turned (36.87 deg) as well as doubled, so the value-noise grids never line up: unturned, the bleed's
// lit veins showed the grid as square blocks and dashes.
float fbm(vec2 p) {
  const mat2 R = mat2(0.8, 0.6, -0.6, 0.8);
  float v = noise(p) * 0.5; p = R * p * 2.0;
  v += noise(p) * 0.25; p = R * p * 2.0;
  return v + noise(p) * 0.125;
}
// Signed distance (screen heights) to the bleed front: positive above it (the old tone), negative below (the new one).
float bleedFront(vec2 uv) {
  const float SPREAD = 0.45;
  vec2 c = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  return uv.y - uToneBleed * (1.0 + SPREAD) + fbm(c * 9.0) * SPREAD;
}
vec3 sceneAt(vec2 uv) {
  vec3 col;
  if (uFlowOn > 0.001) {
    vec2 f = texture2D(uFlow, uv).xy * uFlowTexel * 0.05 * uFlowOn; // how far the water carried this point in a 20th of a second
    float l = length(f);
    if (l > 0.03) f *= 0.03 / l;
    col = vec3(texture2D(inputBuffer, uv - f * 1.25).r, texture2D(inputBuffer, uv - f).g, texture2D(inputBuffer, uv - f * 0.75).b);
  } else col = texture2D(inputBuffer, uv).rgb;
  vec3 tone = uToneFrom;
  if (uToneBleed > 0.0) {
    float d = bleedFront(uv), behind = 1.0 - smoothstep(-1.5 / uRes.y, 1.5 / uRes.y, d);
    tone = mix(uToneFrom, uToneTo, behind);
    // Fresh ink: the new tone comes in lit by the light of the chapter it belongs to, along the front and along veins
    // inside it, then dries down to its dark, so the bleed reads as it travels while both resting tones stay dark. The
    // light follows d over its slope (a distance to the edge that is only true near it): deeper in, where the noise folds,
    // it lights the folds as veins, which is the look kept here. Measured on d alone it went cloudy; on plain height,
    // flat and too bright.
    vec2 g = vec2(bleedFront(uv + vec2(1.5 / uRes.x, 0.0)), bleedFront(uv + vec2(0.0, 1.5 / uRes.y))) - d;
    float dist = d / max(length(g) / 1.5 * uRes.y, 1e-3);
    tone += uToneGlow * behind * exp(min(dist, 0.0) / 0.03) * 0.45 * (1.0 - smoothstep(0.88, 1.0, uToneBleed));
  }
  float dark = 1.0 - smoothstep(0.01, 0.2, dot(col, vec3(0.2126, 0.7152, 0.0722)));
  col += (tone - uInk) * dark;
  return col;
}
float sdRound(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float sdRect(vec2 px, vec4 rect, float radius) { return sdRound(px - (rect.xy + rect.zw * 0.5), rect.zw * 0.5, radius); }
// The lens: a circle stretched along its direction of travel and narrowed across it (squash and stretch).
float sdLens(vec2 px) { vec2 d = px - uLensC; float a = dot(d, uLensDir); vec2 perp = d - a * uLensDir; return length(a / uLensS * uLensDir + perp * uLensS) - uLensR; }
// The music icon's rim colours, in order: orange, warm white, cyan, blue (ping-pong, so there is no seam).
vec3 spectrum(float x) {
  float t = 1.0 - abs(fract(x) * 2.0 - 1.0);
  vec3 a = vec3(1.0, 0.5, 0.16), b = vec3(1.0, 0.93, 0.82), c = vec3(0.3, 0.86, 1.0), d = vec3(0.3, 0.42, 1.0);
  return t < 0.33 ? mix(a, b, t / 0.33) : t < 0.66 ? mix(b, c, (t - 0.33) / 0.33) : mix(c, d, (t - 0.66) / 0.34);
}
// Glass at one pixel, given its signed distance d (negative inside), outward normal n and the shape's centre and size.
vec3 glass(vec2 uv, vec2 px, float d, vec2 n, vec2 cpx, vec2 hs, float bevel, float amount, float tint, float iri, float mag) {
  float inset = max(-d, 0.0);
  float bend = pow(1.0 - clamp(inset / bevel, 0.0, 1.0), 2.2);
  vec2 disp = n * bend * amount;
  vec2 dUv = vec2(disp.x / uRes.x, -disp.y / uRes.y);
  vec2 c = vec2(cpx.x / uRes.x, 1.0 - cpx.y / uRes.y);
  vec2 base = c + (uv - c) * mag;
  vec3 col = vec3(sceneAt(base + dUv * 1.3).r, sceneAt(base + dUv).g, sceneAt(base + dUv * 0.7).b);
  col = mix(col, vec3(0.02, 0.025, 0.03), tint);
  // Rim light: the fixed top-left key, pulled toward the pointer; a fainter back-light on the opposite edge.
  vec2 toPtr = uPtr - cpx;
  vec2 L = normalize(mix(vec2(-0.55, -0.85), toPtr / max(length(toPtr), 1.0), 0.55));
  float rimBand = 1.0 - smoothstep(0.0, 7.0, inset), hair = 1.0 - smoothstep(0.0, 1.6, inset);
  col += rimBand * (pow(max(dot(n, L), 0.0), 2.0) * 0.75 + pow(max(dot(n, -L), 0.0), 2.0) * 0.25) + hair * 0.18;
  col += (1.0 - smoothstep(-hs.y, hs.y * 0.2, px.y - cpx.y)) * 0.035; // a faint sheen on the upper half
  if (iri > 0.0) {
    vec2 rel = (px - cpx) / hs;
    float band = exp(-inset / (bevel * 0.3)); // a thin, bright rim that falls off fast inside
    float diag = pow(abs(dot(normalize(rel * hs), normalize(hs * vec2(1.0, -1.0)))), 3.0); // top-right and bottom-left only
    col += spectrum(inset / bevel * 1.6 + atan(rel.y, rel.x) * 0.22 + uTime * 0.03) * band * diag * iri * 2.4;
  }
  return col;
}
vec2 sdfNormal(vec2 px, vec4 rect, float radius) {
  return normalize(vec2(sdRect(px + vec2(1.0, 0.0), rect, radius) - sdRect(px - vec2(1.0, 0.0), rect, radius),
                        sdRect(px + vec2(0.0, 1.0), rect, radius) - sdRect(px - vec2(0.0, 1.0), rect, radius)) + 1e-5);
}
vec4 panel(vec4 color, vec2 uv, vec2 px, vec4 rect, float radius, float on, float bevel, float amount, float tint, float iri, float shadow) {
  if (on < 0.01) return color;
  float ds = sdRect(px - vec2(0.0, 18.0), rect, radius);
  color.rgb *= 1.0 - (1.0 - smoothstep(-10.0, 46.0, ds)) * shadow * on; // soft shadow, offset down
  float d = sdRect(px, rect, radius);
  if (d > 1.0) return color;
  // The bend's normal comes from the same box rounded by at least the bevel: a tighter corner creases along its diagonal
  // inside the bezel, and the crease showed as a refracted line running in from the corner.
  float nr = min(max(radius, bevel), min(rect.z, rect.w) * 0.5);
  vec3 g = glass(uv, px, d, sdfNormal(px, rect, nr), rect.xy + rect.zw * 0.5, rect.zw * 0.5, bevel, amount, tint, iri, 0.96);
  return vec4(mix(color.rgb, g, (1.0 - smoothstep(-0.5, 0.5, d)) * on), color.a);
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec2 px = vec2(uv.x * uRes.x, (1.0 - uv.y) * uRes.y);
  // Painted in the DOM's stacking order, bottom to top: the card and tiles first, the nav (z-index 10) over them.
  // Card and tiles use the study's own tuning (refraction 1.08, edge 68: a 68px bezel bending up to 103px) and its plain
  // rim, lit band plus hairline. The form card bends less so the fields stay calm.
  vec4 c = vec4(sceneAt(uv), inputColor.a);
  c = panel(c, uv, px, uRect2, uRadius2, uOn2, 48.0, 60.0, 0.3, 0.0, 0.45);
  c = panel(c, uv, px, uRect3, uRadius3, uOn3, 68.0, 103.0, 0.3, 0.0, 0.55);
  c = panel(c, uv, px, uRect4, uRadius4, uOn4, 68.0, 103.0, 0.3, 0.0, 0.55);
  c = panel(c, uv, px, uRect, uRadius, uOn, 20.0, 26.0, 0.38, 0.0, 0.0);
  if (uLensOn > 0.01) {
    float ds = sdLens(px - vec2(0.0, 8.0));
    c.rgb *= 1.0 - (1.0 - smoothstep(-6.0, 22.0, ds)) * 0.3 * uLensOn;
    float d = sdLens(px);
    if (d < 1.0) {
      vec2 n = normalize(vec2(sdLens(px + vec2(1.0, 0.0)) - sdLens(px - vec2(1.0, 0.0)), sdLens(px + vec2(0.0, 1.0)) - sdLens(px - vec2(0.0, 1.0))) + 1e-5);
      vec3 g = glass(uv, px, d, n, uLensC, vec2(uLensR), uLensR * 0.9, uLensR * 0.8, 0.06, 0.5, 0.82); // clear, magnifying
      c.rgb = mix(c.rgb, g, (1.0 - smoothstep(-0.5, 0.5, d)) * uLensOn);
    }
  }
  outputColor = c;
}`;

class LiquidGlassPanels extends Effect {
  constructor() {
    super('LiquidGlassPanels', FRAG, {
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, Uniform>([
        ['uRes', new Uniform(new Vector2(1, 1))], ['uTime', new Uniform(0)], ['uPtr', new Uniform(new Vector2(-1e4, -1e4))],
        ['uLensC', new Uniform(new Vector2())], ['uLensR', new Uniform(0)], ['uLensDir', new Uniform(new Vector2(1, 0))], ['uLensS', new Uniform(1)], ['uLensOn', new Uniform(0)],
        ['uFlow', new Uniform<Texture | null>(null)], ['uFlowTexel', new Uniform(new Vector2(1, 1))], ['uFlowOn', new Uniform(0)],
        ['uInk', new Uniform(TONES[0].clone())], ['uToneFrom', new Uniform(TONES[0].clone())], ['uToneTo', new Uniform(TONES[0].clone())], ['uToneGlow', new Uniform(new Vector3())], ['uToneBleed', new Uniform(0)],
        ...['', '2', '3', '4'].flatMap(n => [[`uRect${n}`, new Uniform(new Vector4())], [`uRadius${n}`, new Uniform(14)], [`uOn${n}`, new Uniform(0)]] as [string, Uniform][]),
      ]),
    });
  }
}

// Which DOM element each panel follows, and its corner radius in px (kept in step with styles.css).
// The nav is fixed, so the canvas can never draw it a frame behind its DOM. Panels that scroll (the copy tiles and the
// contact card) stay in step only while scroll itself runs in the frame loop: on desktop, Lenis is ticked (tickScroll)
// before the panels read their DOM. Touch scroll moves the page on the compositor ahead of the canvas and left a lagging
// glass ghost, so on touch screens those three stay CSS glass and slots 2-4 stay off.
type Panel = { sel: string; n: string; radius: number; narrowRadius?: number };
const NAV_PANEL: Panel = { sel: '.nav', n: '', radius: 14 };
const SCROLLING_PANELS: Panel[] = [
  { sel: '.contact-card', n: '2', radius: 24 },
  { sel: '#top .copy--glass', n: '3', radius: 36, narrowRadius: 28 },
  { sel: '#contact .copy--glass', n: '4', radius: 36, narrowRadius: 28 },
];
const LENS_R = 26;

// Loaded only at quality tier 1 and up: bloom, plus the liquid glass.
export default function Effects() {
  const glass = useMemo(() => new LiquidGlassPanels(), []);
  const { size, gl } = useThree();
  const still = useMemo(prefersReducedMotion, []);
  // The glass droplet stays off: the fluid's stir is the one cursor effect, and two read as clutter.
  const lensOk = false;
  // The stir (fluid.ts): desktop mouse only, never under reduced motion; it sleeps once the water has settled.
  const fluid = useMemo(() => (finePointer() && !still ? createFluid(gl) : null), [still, gl]);
  useEffect(() => () => fluid?.dispose(), [fluid]);
  useEffect(() => { fluid?.resize(size.width, size.height); }, [fluid, size.width, size.height]);
  const stir = useMemo(() => ({ x: 0, y: 0, dx: 0, dy: 0, moved: false, seen: false, idle: 99 }), []);
  const panels = useMemo(() => (smoothScrolling() ? [NAV_PANEL, ...SCROLLING_PANELS] : [NAV_PANEL]), []);
  // Pointer and lens state (CSS px). The lens follows on springs whose x and y settle at different rates, so its path
  // curves (arcs); a press squashes it and a link, button or field under the pointer swells it (the study's motion).
  const lens = useMemo(() => ({ px: 0, py: 0, in: false, hover: false, down: false, x: 0, y: 0, vx: 0, vy: 0, dx: 1, dy: 0, str: 0, size: 0, sv: 0, placed: false }), []);
  useEffect(() => {
    document.documentElement.classList.add('gl-glass');
    document.documentElement.classList.toggle('gl-panels', panels.length > 1); // styles.css thins the tiles' CSS glass
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') { lens.in = false; return; }
      lens.px = e.clientX; lens.py = e.clientY; lens.in = true;
      const x = e.clientX / window.innerWidth, y = 1 - e.clientY / window.innerHeight;
      if (stir.seen) { stir.dx += x - stir.x; stir.dy += y - stir.y; stir.moved = true; }
      stir.x = x; stir.y = y; stir.seen = true;
      lens.hover = !!(e.target as Element | null)?.closest?.('a, button, [role="button"], label, input, textarea');
    };
    const leave = (e: PointerEvent) => { if (!e.relatedTarget) lens.in = false; };
    const down = () => { lens.down = true; }, up = () => { lens.down = false; };
    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerout', leave);
    window.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    return () => {
      document.documentElement.classList.remove('gl-glass', 'gl-panels');
      window.removeEventListener('pointermove', move); document.removeEventListener('pointerout', leave);
      window.removeEventListener('pointerdown', down); window.removeEventListener('pointerup', up);
    };
  }, [lens, panels, stir]);

  useFrame(({ clock }, delta) => {
    const now = document.timeline.currentTime; // this frame's rAF time, the same value Lenis's own loop is given
    tickScroll(typeof now === 'number' ? now : performance.now());
    const u = glass.uniforms, dt = Math.min(delta, 1 / 30);
    (u.get('uRes')!.value as Vector2).set(size.width, size.height);
    u.get('uTime')!.value = still ? 0 : clock.elapsedTime;
    // With no mouse over the page the rim keeps its fixed top-left key light.
    (u.get('uPtr')!.value as Vector2).set(lens.in ? lens.px : size.width * 0.2, lens.in ? lens.py : -size.height);
    // A panel is glass only while its DOM is showing: the nav while not stepped away, the others once their chapter is
    // in. It eases on and off with the DOM's own fade instead of popping.
    const k = 1 - Math.exp(-dt * 6);
    panels.forEach(({ sel, n, radius, narrowRadius = radius }) => {
      const el = document.querySelector(sel);
      const r = el?.getBoundingClientRect();
      const shown = !!el && !el.classList.contains('nav--hidden') && (sel === '.nav' || !!el.closest('.is-in'))
        && !document.documentElement.classList.contains('is-locked');
      const visible = shown && !!r && r.bottom > 0 && r.top < size.height && r.width > 0;
      if (r) (u.get(`uRect${n}`)!.value as Vector4).set(r.left, r.top, r.width, r.height);
      u.get(`uRadius${n}`)!.value = Math.min(size.width < 1024 ? narrowRadius : radius, (r?.height ?? 0) / 2);
      const on = u.get(`uOn${n}`)!;
      on.value = still ? (visible ? 1 : 0) : on.value + ((visible ? 1 : 0) - on.value) * k;
    });

    // The stir: this frame's pointer movement goes in as one splat; the water runs until it has settled (3 s).
    if (fluid) {
      if (stir.moved) { fluid.splat(stir.x, stir.y, stir.dx, stir.dy); stir.dx = stir.dy = 0; stir.moved = false; stir.idle = 0; } else stir.idle += dt;
      const awake = stir.idle < 3;
      if (awake) fluid.step(dt);
      u.get('uFlow')!.value = fluid.texture();
      (u.get('uFlowTexel')!.value as Vector2).fromArray(fluid.texel());
      u.get('uFlowOn')!.value = awake ? 1 : 0;
    }
    // Chapter tones: the dark each chapter keeps. The new one starts to bleed in as the chapter's copy arrives and is
    // complete as the hand-over ends, when the light packet reaches the chapter (into the stack: the first slab).
    const st = story(), from = TONES[st.i], to = TONES[Math.min(TONES.length - 1, st.i + 1)];
    (u.get('uToneFrom')!.value as Vector3).copy(from);
    (u.get('uToneTo')!.value as Vector3).copy(to);
    (u.get('uToneGlow')!.value as Vector3).copy(GLOWS[Math.min(GLOWS.length - 1, st.i + 1)]);
    u.get('uToneBleed')!.value = st.gap > 0 && !from.equals(to) ? bleedAt(st.gap) : 0;

    if (!lensOk) return;
    const L = lens;
    if (!L.placed && L.in) { L.x = L.px; L.y = L.py; L.placed = true; }
    for (let i = 0, h = dt / 2; i < 2; i++) { // two half-steps keep the springs stable at low frame rates
      L.vx += (-170 * (L.x - L.px) - 14 * L.vx) * h; L.x += L.vx * h;
      L.vy += (-115 * (L.y - L.py) - 11.5 * L.vy) * h; L.y += L.vy * h;
      const target = L.in ? (L.down ? 0.82 : L.hover ? 1.45 : 1) : 0;
      L.sv += (-420 * (L.size - target) - 24 * L.sv) * h; L.size += L.sv * h;
    }
    const sp = Math.hypot(L.vx, L.vy);
    if (sp > 40) { L.dx = L.vx / sp; L.dy = L.vy / sp; }
    L.str += (Math.min(0.22, sp / 6000) - L.str) * Math.min(1, dt * 16);
    (u.get('uLensC')!.value as Vector2).set(L.x, L.y);
    (u.get('uLensDir')!.value as Vector2).set(L.dx, L.dy);
    u.get('uLensS')!.value = 1 + L.str;
    u.get('uLensR')!.value = LENS_R * Math.max(0, L.size);
    u.get('uLensOn')!.value = Math.min(1, Math.max(0, L.size));
  });
  return (
    <EffectComposer multisampling={0}>
      <Bloom mipmapBlur intensity={1.1} luminanceThreshold={0.7} luminanceSmoothing={0.2} />
      <primitive object={glass} />
    </EffectComposer>
  );
}
