import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { MeshTransmissionMaterial, PerformanceMonitor, RoundedBox, useFBO } from '@react-three/drei';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { layers } from '../content/site';
import { story, progress, smooth, clamp01, prefersReducedMotion, finePointer, stackedLayout } from '../scroll';
import {
  BEND, WALL_Z, COLORS, glassRuns, stubs, splices, gasSegments, GAS_ORDER_MAX, SLAB_Y, slabU, SWAP, SPHERE, PILL, END,
  stations, chapterPose, pulseU, swapState, mainSpine, handoffs, VALVE, monogram, monogramReturns, HERO_TOP_Y, ENTRY_NDC_X, HAND, V, type GasId,
} from './world';
import { scrollSpeed, setScrollSpeed } from '../scroll';
import { introSeen, introElapsed, markIntroSeen, setSceneReady } from '../intro';
import type { HandPose } from './Hand';

const Effects = lazy(() => import('./Effects'));
const FOV = 35;
const TUBE_R = 0.1, GAS_R = 0.074, HALO_R = 0.3, SPILL_R = 1.0;

// ---------- geometry ----------
function bentPath(pts: THREE.Vector3[], r: number) {
  const path = new THREE.CurvePath<THREE.Vector3>();
  let prev = pts[0].clone();
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const ab = b.clone().sub(a), bc = c.clone().sub(b);
    const rr = Math.min(r, ab.length() / 2, bc.length() / 2);
    const p1 = b.clone().sub(ab.normalize().multiplyScalar(rr)), p2 = b.clone().add(bc.normalize().multiplyScalar(rr));
    if (prev.distanceTo(p1) > 1e-4) path.add(new THREE.LineCurve3(prev, p1));
    path.add(new THREE.QuadraticBezierCurve3(p1, b.clone(), p2));
    prev = p2;
  }
  path.add(new THREE.LineCurve3(prev, pts[pts.length - 1].clone()));
  return path;
}
const tubeGeo = (pts: THREE.Vector3[], radius: number, radial: number, bend = BEND) => {
  const path = bentPath(pts, bend);
  return new THREE.TubeGeometry(path as unknown as THREE.Curve<THREE.Vector3>, Math.min(3000, Math.max(8, Math.ceil(path.getLength() * 10))), radius, radial, false);
};

// The request run as a curve, and where each station sits along it (for the pulse's stops).
const requestCurve = bentPath(gasSegments.find(g => g.id === 'request')!.pts, BEND);
function uOnCurve(curve: THREE.Curve<THREE.Vector3>, p: THREE.Vector3) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i <= 600; i++) { const d = curve.getPointAt(i / 600).distanceTo(p); if (d < bestD) { bestD = d; best = i / 600; } }
  return best;
}
const requestStops = [...new Set(stations.filter(s => s.chapter === 2).map(s => Math.round(uOnCurve(requestCurve, s.pos) * 1000) / 1000)), 1].sort((a, b) => a - b);
const stubJunctionU = stubs.map(([a]) => uOnCurve(requestCurve, a));

// ---------- shaders (one light, top left, in view space) ----------
const VERT = /* glsl */`
varying vec3 vN; varying vec3 vV; varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
const GLASS_FRAG = /* glsl */`
uniform vec3 uTint; uniform float uAlpha; varying vec3 vN; varying vec3 vV;
void main() {
  vec3 n = normalize(vN), v = normalize(vV);
  float facing = abs(dot(n, v));
  float rim = pow(1.0 - facing, 5.0) * 0.75; // narrow bright edges, clear middle
  vec3 h = normalize(normalize(vec3(-0.45, 0.75, 0.5)) + v);
  float spec = pow(max(dot(n, h), 0.0), 120.0) * 1.4;
  gl_FragColor = vec4(uTint + vec3(spec), clamp(0.015 + rim + spec, 0.0, 1.0) * uAlpha);
}`;
// Gas and halo light only inside [uFrom, uTo] along the tube, so scroll can scrub how much is lit.
const RANGE = /* glsl */`
uniform float uFrom; uniform float uTo; uniform float uLevel; uniform float uLife; uniform float uClock;
// Live gas (the hero's tube while its chapter is on screen): the brightness breathes slowly, out of step along the tube,
// and every few seconds a soft brighter band of current runs along it. uLife 0 is a steady tube.
float alive() {
  if (uLife <= 0.0) return 1.0;
  float x = vUv.x;
  float breath = 0.06 * sin(uClock * 1.25 + x * 9.0) + 0.03 * sin(uClock * 0.71 - x * 23.0);
  float head = fract(uClock / 4.5) * 1.4 - 0.2, q = (x - head) / 0.05;
  return 1.0 + uLife * (breath + 0.22 * exp(-q * q));
}
float lit() {
  float e = 0.006;
  // An empty range lights nothing (no stray sliver at the start of a run before its pulse arrives).
  return step(0.0015, uTo - uFrom) * smoothstep(uFrom - e, uFrom + e, vUv.x) * (1.0 - smoothstep(uTo - e, uTo + e, vUv.x)) * uLevel * alive();
}`;
const GAS_FRAG = /* glsl */`
uniform vec3 uColor; varying vec3 vN; varying vec3 vV; varying vec2 vUv;
${RANGE}
void main() {
  float k = lit(); if (k < 0.002) discard;
  float facing = abs(dot(normalize(vN), normalize(vV)));
  vec3 c = uColor * (0.5 + 1.3 * pow(facing, 1.6)) + vec3(0.35) * pow(facing, 10.0);
  gl_FragColor = vec4(c * k, 1.0);
}`;
const HALO_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uStrength; varying vec3 vN; varying vec3 vV; varying vec2 vUv;
${RANGE}
void main() {
  float k = lit(); if (k < 0.002) discard;
  float g = pow(abs(dot(normalize(vN), normalize(vV))), 2.6) * uStrength * k;
  gl_FragColor = vec4(uColor * g, g);
}`;

const glassMat = (alpha = 1) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: GLASS_FRAG, transparent: true, depthWrite: false, uniforms: { uTint: { value: new THREE.Color('#cfd8ea') }, uAlpha: { value: alpha } } });
const rangeUniforms = () => ({ uFrom: { value: 0 }, uTo: { value: 1 }, uLevel: { value: 0 }, uLife: { value: 0 }, uClock: { value: 0 } });
const gasMat = (color: THREE.Color) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: GAS_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uColor: { value: color.clone() }, ...rangeUniforms() } });
const haloMat = (color: THREE.Color, strength: number) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: HALO_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uColor: { value: color.clone() }, uStrength: { value: strength }, ...rangeUniforms() } });
type RangeMat = THREE.ShaderMaterial & { uniforms: ReturnType<typeof rangeUniforms> };
const setRange = (m: THREE.ShaderMaterial, from: number, to: number, level: number) => { const u = (m as RangeMat).uniforms; u.uFrom.value = from; u.uTo.value = to; u.uLevel.value = level; };

const heroLife = { still: prefersReducedMotion(), next: 6 + Math.random() * 6, at: -1 };

// ---------- intro (first visit): a glass hand charges an orb and throws it into the pipe; the light spreads from there ----------
// Starts when the loader lifts (intro.ts), about 3.6 s, once per session. Skipped under reduced motion.
const T = { enter: 0.7, charge: 0.95, wind: 2.1, throw: 2.28, hit: 2.6, fill: 1.9 }; // seconds since the start
const T_END = T.hit + T.fill;
let introDone = introSeen;
function introTime() {
  if (introDone || prefersReducedMotion()) return 99;
  const t = introElapsed();
  if (t > T_END + 0.6) { introDone = true; markIntroSeen(); }
  return t;
}
// Eases in and out: the orb visibly slides left from the entry before it runs on down the pipe (slow in, slow out).
const introFill = () => smooth(0, 1, (introTime() - T.hit) / T.fill);
let hitU = -1; // where the orb enters the hero run (0 = the end off the right edge), solved by Intro as it throws
// The hero run stays dark until the orb enters, then fills both ways from that point: left and down behind the sliding
// orb, and right, off the edge, toward where the pipe comes from.
function heroRange(): [number, number] {
  const t = introTime();
  if (t >= 99) return [0, 1];
  if (t < T.hit || hitU < 0) return [0, 0];
  const f = introFill();
  return [hitU * (1 - f), hitU + (1 - hitU) * f];
}

// JBM behaves like a real neon sign: when the light reaches it each letter strikes in turn with a stutter, then holds
// steady (one ignition, the page's last moment; no repeating buzz). The strike replays each time the visitor arrives at the end.
let monoIgnitedAt = -1;
const STRIKE: [number, number][] = [[0.06, 0.2], [0.11, 0.95], [0.19, 0.06], [0.25, 1], [0.31, 0.35], [0.36, 1]];
function monoFlicker(t: number): number[] {
  const s = story();
  const lit = s.i === 5 && smooth(0.2, 0.85, progress(5)) * (GAS_ORDER_MAX + 1.5) > GAS_ORDER_MAX + 0.05;
  if (!lit || prefersReducedMotion()) { monoIgnitedAt = -1; return [1, 1, 1]; }
  if (monoIgnitedAt < 0) monoIgnitedAt = t;
  return [0, 1, 2].map(l => {
    const k = t - monoIgnitedAt - l * 0.3;
    if (k < 0) return 0.05;
    return k < 0.36 ? STRIKE.find(([until]) => k < until)![1] : 1;
  });
}
function chapterWeight(i: number) {
  const s = story();
  if (s.gap > 0) return i === s.i ? 1 - s.gap : i === s.i + 1 ? s.gap : 0;
  return i === s.i ? 1 : 0;
}
function lighting(id: GasId, order: number): [number, number, number] {
  const dim = (i: number) => 0.22 + 0.78 * chapterWeight(i);
  let r: [number, number, number];
  switch (id) {
    case 'hero': { const [a, b] = heroRange(); r = [a, b, dim(0)]; break; }
    case 'skills': { // fills down the stack with the beam and stays lit behind it
      // In the hand-over into the stack the tube fills behind the hand-over packet (Comet), never ahead of it; once the
      // chapter starts the light leads the active slab by 0.62, eased in, so the two meet without a jump (it used to leap
      // three units through the first slab on the chapter's first frame).
      const s = story(), y = SLAB_Y[0] - 1.2 * progress(1) * (SLAB_Y.length - 1), py = packetY();
      const end = s.i > 1 ? 1 : s.i === 1 ? slabU(y - 0.62 * smooth(0, 0.12, progress(1))) : s.i === 0 && py !== null ? Math.max(0, slabU(py)) : 0;
      r = [0, end, dim(1)]; break;
    }
    case 'request': r = [0, pulseU(progress(2), requestStops), dim(2)]; break;
    case 'stubA': case 'stubB': {
      const j = stubJunctionU[id === 'stubA' ? 0 : 1] + (id === 'stubB' ? 0.03 : 0); // branches fire one after the other (staggering)
      r = [0, clamp01((pulseU(progress(2), requestStops) - j) / 0.05), dim(2)]; break;
    }
    case 'upTop': r = [0, 1, 0.25 + 0.75 * chapterWeight(3)]; break;
    case 'upBottom': r = [0, 1, swapState(progress(3)).seated ? dim(3) : 0.12]; break;
    case 'agentsA': case 'agentsB': {
      const p = progress(4), strike = p < 0.14 && p > 0.01 ? 0.55 + 0.45 * Math.sin(p * 220) : 1; // the orange strikes at the splice
      r = [0, 1, strike * dim(4)]; break;
    }
    default: r = [0, 1, dim(5)];
  }
  // Hand-over: the chapter being left drains as its light leaves down the pipe in the packet.
  const s = story();
  if (s.gap > 0 && order <= s.i + 1 && (id !== 'skills' || s.i === 1)) r[2] *= 1 - 0.75 * smooth(0, 0.5, s.gap);
  // Contact: a wave of light runs the whole circuit from the first segment to the last (peak-end); the monogram lights last.
  const wave = clamp01(smooth(0.2, 0.85, progress(5)) * (GAS_ORDER_MAX + 1.5) - order);
  if (id === 'mono' && wave <= 0) r[2] *= 0.35;
  if (wave > 0 && s.i === 5) r = [0, 1, Math.max(r[2], wave)];
  r[2] *= 1 + 0.35 * scrollSpeed(); // a fast flick brightens the gas for a moment, then it settles (exaggeration, follow-through)
  return r;
}

// ---------- labels: plain DOM spans, positioned each frame from 3D anchors ----------
const labelDefs = [
  ...layers.map((l, i) => ({ id: `slab-${i}`, text: l.name, cls: 'slab-label' })),
  ...layers.flatMap((l, i) => l.tech.map((t, k) => ({ id: `chip-${i}-${k}`, text: t, cls: 'tech-chip' }))),
  ...stations.map((s, i) => ({ id: `st-${i}`, text: s.label, cls: `station3d station3d--${s.side}` })),
  { id: 'old', text: 'PHP 7.2 · Laravel 7 · end of life', cls: 'station3d station3d--right station3d--warn' },
];
const labelState = new Map<string, { pos: THREE.Vector3; opacity: number; active?: boolean }>();
const setLabel = (id: string, pos: THREE.Vector3, opacity: number, active?: boolean) => {
  const s = labelState.get(id);
  if (s) { s.pos.copy(pos); s.opacity = opacity; s.active = active; } else labelState.set(id, { pos: pos.clone(), opacity, active });
};
function LabelProjector({ els }: { els: RefObject<(HTMLSpanElement | null)[]> }) {
  const { camera, size } = useThree();
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    labelDefs.forEach((d, i) => {
      const el = els.current?.[i], st = labelState.get(d.id);
      if (!el || !st) return;
      v.copy(st.pos).project(camera);
      const visible = v.z < 1 && st.opacity > 0.01;
      el.style.opacity = visible ? String(st.opacity) : '0';
      let x = ((v.x + 1) / 2) * size.width;
      // Labels never run off screen (phones especially): each is kept inside the viewport by the side it sits on.
      // Tech chips also keep clear of the chapter rail on desktop.
      // Phones: near the bottom-right corner a label (tech chips included) also keeps clear of the floating back-to-top button.
      const w = (el.firstElementChild as HTMLElement | null)?.offsetWidth ?? 120, edge = 12;
      const nearButton = size.width < 1024 && ((1 - v.y) / 2) * size.height > size.height - 100;
      const right = size.width - (size.width >= 1024 ? 96 : nearButton ? 84 : edge); // desktop: clear of the chapter rail
      if (d.cls === 'tech-chip') x = Math.min(x, (nearButton ? size.width - 72 : size.width) - w - (size.width >= 1024 ? 96 : 20));
      else if (d.cls.includes('--right')) x = Math.min(x, right - w - 16);
      else if (d.cls.includes('--left')) x = Math.max(x, w + 16 + edge);
      else if (d.cls.includes('--above') || d.cls.includes('--below')) x = Math.min(Math.max(x, w / 2 + edge), right - w / 2);
      if (visible) el.style.transform = `translate3d(${x}px, ${((1 - v.y) / 2) * size.height}px, 0)`;
      if (st.active !== undefined) el.dataset.active = String(st.active);
    });
  });
  return null;
}

// ---------- pieces ----------
const Z = new THREE.Vector3(0, 0, 1), UP = new THREE.Vector3(0, 1, 0);
const quat = (from: THREE.Vector3, dir: THREE.Vector3) => new THREE.Quaternion().setFromUnitVectors(from, dir.clone().normalize());

function Instanced({ items, geometry, material }: { items: { pos: THREE.Vector3; q: THREE.Quaternion }[]; geometry: THREE.BufferGeometry; material: THREE.Material }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    const m = ref.current; if (!m) return;
    const o = new THREE.Object3D();
    items.forEach((it, i) => { o.position.copy(it.pos); o.quaternion.copy(it.q); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
    m.instanceMatrix.needsUpdate = true;
  }, [items]);
  return items.length ? <instancedMesh ref={ref} args={[geometry, material, items.length]} frustumCulled={false} /> : null;
}

function Circuit({ radial }: { radial: number }) {
  const parts = useMemo(() => {
    const glassGeo = mergeGeometries([
      ...glassRuns.map(r => tubeGeo(r, TUBE_R, radial)), ...stubs.map(s => tubeGeo(s, TUBE_R, radial, 0)),
      ...monogram.map(m => tubeGeo(m, TUBE_R, radial, 0.45)),
    ].map(g => g.toNonIndexed()))!;
    const returns = mergeGeometries(monogramReturns.map(r => tubeGeo(r, TUBE_R * 0.9, 8, 0.3).toNonIndexed()))!;
    const segs = gasSegments.map((g, k) => ({
      ...g, key: `${g.id}-${k}`,
      gasGeo: tubeGeo(g.pts, GAS_R, 10, g.id === 'mono' ? 0.45 : BEND), haloGeo: tubeGeo(g.pts, HALO_R, 12, g.id === 'mono' ? 0.45 : BEND), spillGeo: tubeGeo(g.pts, SPILL_R, 12, g.id === 'mono' ? 0.45 : BEND),
      gas: gasMat(COLORS[g.gas]), halo: haloMat(COLORS[g.gas], 0.55), spill: haloMat(COLORS[g.gas], 0.15),
    }));
    // Standoffs hold the tube off the wall, on straight in-plane stretches clear of the bends.
    const posts: { pos: THREE.Vector3; q: THREE.Quaternion }[] = [], clips: { pos: THREE.Vector3; q: THREE.Quaternion }[] = [];
    glassRuns.forEach(run => run.slice(1).forEach((b, k) => {
      const a = run[k]; if (a.z !== 0 || b.z !== 0) return;
      const len = a.distanceTo(b), usable = len - 2 * (BEND + 0.4); if (usable <= 0) return;
      const n = Math.max(1, Math.floor(usable / 2.6)), dir = b.clone().sub(a).normalize();
      for (let i = 0; i < n; i++) {
        const pos = a.clone().lerp(b, (BEND + 0.4 + usable * (n === 1 ? 0.5 : i / (n - 1))) / len);
        posts.push({ pos: pos.clone().setZ(WALL_Z / 2), q: quat(UP, Z) });
        clips.push({ pos, q: quat(Z, dir) });
      }
    }));
    const electrodes = [...stubs.map(([a, b]) => ({ pos: b, q: quat(UP, b.clone().sub(a)) })), ...splices.flatMap(([a, b]) => [{ pos: a, q: quat(UP, V(0, -1)) }, { pos: b, q: quat(UP, V(0, -1)) }]), { pos: END, q: quat(UP, V(-1, 0)) }];
    const cables = splices.map(s => tubeGeo(s, 0.014, 6, 0));
    return { glassGeo, returns, segs, posts, clips, electrodes, cables };
  }, [radial]);
  useEffect(() => () => {
    parts.glassGeo.dispose(); parts.returns.dispose(); parts.cables.forEach(c => c.dispose());
    parts.segs.forEach(s => { [s.gasGeo, s.haloGeo, s.spillGeo, s.gas, s.halo, s.spill].forEach(x => x.dispose()); });
  }, [parts]);
  const glass = useMemo(() => glassMat(), []);
  const mats = useMemo(() => ({
    electrode: new THREE.MeshBasicMaterial({ color: new THREE.Color('#FF4B3A').multiplyScalar(1.6), toneMapped: false }),
    metal: new THREE.MeshStandardMaterial({ color: '#2B2E36', metalness: 0.7, roughness: 0.35 }),
  }), []);
  const geos = useMemo(() => ({
    capsule: new THREE.CapsuleGeometry(0.045, 0.11, 4, 10),
    post: new THREE.CylinderGeometry(0.016, 0.016, Math.abs(WALL_Z), 8),
    clip: new THREE.TorusGeometry(TUBE_R * 1.1, 0.012, 6, 20),
  }), []);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime, mono = monoFlicker(t);
    // The hero's tube lives while the hero is on screen (after the intro, never under reduced motion): it breathes, a
    // current runs along it (alive() in RANGE), and now and then it ticks, a quick double dip, as real neon does.
    const life = heroLife.still || introTime() < 99 ? 0 : chapterWeight(0);
    if (t >= heroLife.next) { heroLife.at = t; heroLife.next = t + 10 + Math.random() * 10; }
    const k = t - heroLife.at, tick = k >= 0 && (k < 0.06 || (k > 0.11 && k < 0.17)) ? 1 - 0.15 * life : 1;
    parts.segs.forEach(s => {
      const [from, to, lvl] = lighting(s.id, s.order);
      const level = (s.letter === undefined ? lvl : lvl * mono[s.letter]) * (s.id === 'hero' ? tick : 1);
      setRange(s.gas, from, to, level * 1.5); setRange(s.halo, from, to, level); setRange(s.spill, from, to, level);
      if (s.id === 'hero') [s.gas, s.halo, s.spill].forEach(m => { const u = (m as RangeMat).uniforms; u.uLife.value = life; u.uClock.value = t; });
    });
  });

  return (
    <group>
      <mesh position={[1, -28, WALL_Z]}><planeGeometry args={[80, 110]} /><meshStandardMaterial color="#0E1015" roughness={0.95} /></mesh>
      {parts.segs.map(s => <mesh key={`s${s.key}`} geometry={s.spillGeo} material={s.spill} position-z={WALL_Z + 0.05} />)}
      <mesh geometry={parts.returns} material={mats.metal} />{/* painted-out returns between the monogram's letters */}
      <Instanced items={parts.posts} geometry={geos.post} material={mats.metal} />
      <Instanced items={parts.clips} geometry={geos.clip} material={mats.metal} />
      {parts.cables.map((c, i) => <mesh key={`c${i}`} geometry={c} material={mats.metal} />)}
      <Instanced items={parts.electrodes} geometry={geos.capsule} material={mats.electrode} />
      {parts.segs.map(s => <mesh key={`g${s.key}`} geometry={s.gasGeo} material={s.gas} renderOrder={1} />)}
      <mesh geometry={parts.glassGeo} material={glass} renderOrder={3} />
      {parts.segs.map(s => <mesh key={`h${s.key}`} geometry={s.haloGeo} material={s.halo} renderOrder={4} />)}
    </group>
  );
}

// Liquid glass: real refraction from a shared buffer (the scene rendered once without the glass), so five
// slabs, the sphere and the button cost one extra pass, not seven. Lower tiers fall back to clear coated glass.
const fallbackGlass = glassMat(1);
function LiquidGlass({ tier, buffer, ca = 0.35, thickness = 0.6, tint = '#e8eeff', distortion = 0.25 }: { tier: number; buffer?: THREE.Texture; ca?: number; thickness?: number; tint?: string; distortion?: number }) {
  if (tier >= 1 && buffer) return <MeshTransmissionMaterial buffer={buffer} transmission={1} thickness={thickness} roughness={0.12} ior={1.35} chromaticAberration={ca} anisotropicBlur={distortion > 0 ? 0.2 : 0.02} distortion={distortion} distortionScale={0.4} temporalDistortion={distortion > 0 ? 0.04 : 0} backside={false} color={tint} />;
  return <primitive object={fallbackGlass} attach="material" />; // clear glass (edges and highlight), no extra render pass
}

// Once the beam has passed through a slab, the slab keeps shining: argon caught in the glass, brightest at its edges.
const SLAB_GLOW_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uShine; varying vec3 vN; varying vec3 vV;
void main() {
  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.8);
  float g = (0.08 + 1.05 * f) * uShine;
  gl_FragColor = vec4(uColor * g, g);
}`;

// A soft round light (white, so materials tint it), shared by the slab bars and the depth layers.
let discTex: THREE.Texture | null = null;
function softDisc() {
  if (discTex) return discTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d')!; const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.45, 'rgba(255,255,255,0.3)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  discTex = new THREE.CanvasTexture(c); discTex.colorSpace = THREE.SRGBColorSpace; return discTex;
}
function Slabs({ tier, buffer }: { tier: number; buffer?: THREE.Texture }) {
  const groups = useRef<(THREE.Group | null)[]>([]);
  const anchor = useMemo(() => new THREE.Vector3(), []);
  const glows = useMemo(() => SLAB_Y.map(() => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: SLAB_GLOW_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uColor: { value: COLORS.argon.clone().multiplyScalar(1.5) }, uShine: { value: 0 } } })), []);
  const camera = useThree(st => st.camera);
  useFrame((_, dt) => {
    const a = progress(1) * (SLAB_Y.length - 1), k = 1 - Math.exp(-dt * 8), here = chapterWeight(1), s = story();
    // Where the light is in the stack, in slab steps: in the hand-over it is the packet coming down (Comet), then the
    // chapter's own beam, continuous between them, so the first slab warms as the packet reaches it.
    const py = s.i === 0 ? packetY() : null;
    const beam = s.i === 0 ? (py === null ? -2 : (SLAB_Y[0] - py) / 1.2) : a;
    // In the contact chapter the closing wave of light re-lights the whole stack with the rest of the circuit (peak-end).
    const wave = s.i === 5 ? clamp01(smooth(0.2, 0.85, progress(5)) * (GAS_ORDER_MAX + 1.5) - 1) : 0;
    SLAB_Y.forEach((y, i) => {
      const g = groups.current[i]; if (!g) return;
      const w = smooth(0, 1, clamp01(1 - Math.abs(a - i))); // 1 on the active layer, easing off to its neighbours
      g.position.lerp(V(1.5, y + 0.14 * w, 0.62 * w), k); // the active slab slides out toward you from its place in the stack (origin awareness)
      g.rotation.y += (-0.16 * w - g.rotation.y) * k;
      g.scale.setScalar(g.scale.x + (1 + 0.05 * w - g.scale.x) * k);
      // The two slabs above the active one give their label's place to the active layer's rising chips.
      const clear = a - i > 0.4 ? smooth(2.4, 3, a - i) : 1;
      setLabel(`slab-${i}`, g.localToWorld(anchor.set(1.85, 0, 1.15)), here * (0.6 + 0.4 * w) * clear, w > 0.6); // ≥0.6: readable, not just present
      // Once the beam is through the glass, that layer's technologies rise out beside it, one after another (staggering).
      layers[i].tech.forEach((_, k) => {
        const show = smooth(0.4 + k * 0.06, 0.7 + k * 0.06, w);
        setLabel(`chip-${i}-${k}`, g.localToWorld(anchor.set(2.05, 0.95 - k * 0.36 + 0.25 * (1 - show), 0.15)), here * show);
      });
      // Each slab warms as the beam reaches it and is fully lit once the beam is through (anticipation, follow-through),
      // and a ring of light spreads across it on that same beat.
      const passed = s.i > 1 ? 1 : smooth(i - 0.6, i + 0.25, beam);
      const ring = rings.current[i];
      if (ring) { ring.scale.setScalar(0.25 + 2.4 * passed); (ring.material as THREE.MeshBasicMaterial).opacity = here * 2.2 * passed * (1 - passed); }
      // The glow shells are additive and take no fog: from the contact chapter's far end pose their thin edges alias into
      // a wire cage, so they fade with distance the way the fog fades everything else.
      const far = 1 - smooth(24, 46, camera.position.distanceTo(g.position));
      glows[i].uniforms.uShine.value = Math.max(passed * (0.3 + 0.7 * here), wave) * far;
      // In their place, far off, each slab the wave relights reads as one soft bar of argon (no thin edges to alias).
      const bar = bars.current[i];
      if (bar) { bar.position.copy(g.position); (bar.material as THREE.SpriteMaterial).opacity = wave * (1 - far) * 0.9; }
    });
  });
  const rings = useRef<(THREE.Mesh | null)[]>([]), bars = useRef<(THREE.Sprite | null)[]>([]);
  const ringGeo = useMemo(() => new THREE.RingGeometry(0.92, 1, 64), []);
  return <>{SLAB_Y.map((y, i) => (
    <group key={i}>
      <group ref={el => { groups.current[i] = el; }} position={[1.5, y, 0]}>
        <RoundedBox args={[3.4, 0.16, 2.2]} radius={0.07} smoothness={4}><LiquidGlass tier={tier} buffer={buffer} /></RoundedBox>
        <RoundedBox args={[3.4, 0.16, 2.2]} radius={0.07} smoothness={4} scale={1.01} material={glows[i]} renderOrder={5} />
      </group>
      <sprite ref={el => { bars.current[i] = el; }} scale={[5.4, 1.2, 1]}>
        <spriteMaterial map={softDisc()} color={COLORS.argon.clone().multiplyScalar(1.4)} transparent opacity={0} blending={THREE.AdditiveBlending} depthWrite={false} fog={false} toneMapped={false} />
      </sprite>
      <mesh ref={el => { rings.current[i] = el; }} geometry={ringGeo} position={[1.5, y + 0.1, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <meshBasicMaterial color={COLORS.argon.clone().multiplyScalar(1.6)} transparent opacity={0} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />
      </mesh>
    </group>
  ))}</>;
}

function Swap({ radial }: { radial: number }) {
  const old = useRef<THREE.Group>(null), next = useRef<THREE.Group>(null), gapA = useRef<THREE.Mesh>(null), gapB = useRef<THREE.Mesh>(null);
  const anchor = useMemo(() => new THREE.Vector3(), []);
  const len = SWAP.top - SWAP.bottom;
  const g = useMemo(() => ({
    tube: tubeGeo([V(0, len / 2), V(0, -len / 2)], TUBE_R, radial, 0), core: tubeGeo([V(0, len / 2), V(0, -len / 2)], GAS_R, 10, 0),
    capsule: new THREE.CapsuleGeometry(0.045, 0.11, 4, 10),
  }), [radial, len]);
  // Failing state: hairline cracks on the glass, sparks escaping from them, sputtering gas (exaggeration, secondary action).
  const cracks = useMemo(() => {
    const paths = [[[0.02, 1.0], [0.06, 0.78], [-0.02, 0.62], [0.05, 0.4], [0.0, 0.26]], [[-0.03, -0.1], [0.04, -0.3], [-0.05, -0.48], [0.03, -0.7], [-0.02, -0.9]], [[0.05, 0.12], [0.08, 0.02], [0.03, -0.06]]];
    const pos: number[] = [];
    paths.forEach(p => p.slice(1).forEach(([x, y], k) => { const [px, py] = p[k]; pos.push(px, py, TUBE_R * 1.04, x, y, TUBE_R * 1.04); }));
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return { geo, origins: paths.map(p => V(p[Math.floor(p.length / 2)][0], p[Math.floor(p.length / 2)][1], TUBE_R)) };
  }, []);
  const sparks = useMemo(() => {
    const n = 36, geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const vel = Array.from({ length: n }, (_, j) => V(Math.sin(j * 12.9) * 0.9, 0.6 + (j % 5) * 0.25, 0.6 + Math.cos(j * 7.3) * 0.4));
    return { geo, vel, n };
  }, []);
  const sparkMat = useMemo(() => new THREE.PointsMaterial({ color: new THREE.Color('#FFB070').multiplyScalar(1.8), size: 0.05, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), []);
  const crackMat = useMemo(() => new THREE.LineBasicMaterial({ color: new THREE.Color('#FFD9B0').multiplyScalar(1.6), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), []);
  const m = useMemo(() => ({
    oldGlass: glassMat(1), newGlass: glassMat(1), oldGas: new THREE.MeshBasicMaterial({ color: new THREE.Color('#FF6A2A').multiplyScalar(1.3), transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }),
    newGas: gasMat(COLORS.argon), newHalo: haloMat(COLORS.argon, 0.55), electrode: new THREE.MeshBasicMaterial({ color: new THREE.Color('#FF4B3A'), toneMapped: false }),
  }), []);
  useFrame(({ clock }) => {
    const s = swapState(progress(3));
    const f = s.failing * chapterWeight(3), sputter = Math.random() > 0.45 ? 1 : 0.15;
    if (old.current) {
      old.current.position.copy(s.oldPos).add(V((Math.random() - 0.5) * 0.035 * f, (Math.random() - 0.5) * 0.02 * f, 0)); // it shakes while failing
      old.current.rotation.z = s.oldRot + 0.05 * s.failing; // and sits slightly kinked
    }
    m.oldGlass.uniforms.uAlpha.value = s.oldOpacity;
    m.oldGas.opacity = s.oldOpacity * (0.15 + (0.75 * sputter) * f + 0.2 * (1 - s.failing));
    crackMat.opacity = f * (0.45 + 0.55 * sputter);
    sparkMat.opacity = f;
    const arr = sparks.geo.attributes.position.array as Float32Array, t = clock.elapsedTime;
    for (let j = 0; j < sparks.n; j++) {
      const ph = (t * 1.4 + j * 0.137) % 1, o = cracks.origins[j % cracks.origins.length], v = sparks.vel[j];
      arr[j * 3] = o.x + v.x * ph * 0.6; arr[j * 3 + 1] = o.y + v.y * ph * 0.5 - 1.6 * ph * ph; arr[j * 3 + 2] = o.z + v.z * ph * 0.6;
    }
    sparks.geo.attributes.position.needsUpdate = true;
    // Its label goes with it: gone by the time the old segment has lifted out of the line.
    const leaving = 1 - smooth(0.14, 0.4, progress(3));
    if (old.current) setLabel('old', old.current.localToWorld(anchor.set(0.3, -len / 2 - 0.2, 0)), chapterWeight(3) * leaving);
    if (next.current) { next.current.visible = s.newVisible; next.current.position.copy(s.newPos); next.current.scale.y = s.newScaleY; }
    setRange(m.newGas, 0, 1, s.seated ? 1.5 * (0.3 + 0.7 * chapterWeight(3)) : 0); setRange(m.newHalo, 0, 1, s.seated ? 1 : 0);
    const flash = 1 + 2.5 * s.flash;
    m.electrode.color.set('#FF4B3A').multiplyScalar(flash);
    [gapA.current, gapB.current].forEach(e => { if (e) e.visible = s.gapOpen || s.flash > 0; });
  });
  const base = V(SWAP.x, (SWAP.top + SWAP.bottom) / 2);
  return (
    <group position={base}>
      <group ref={old}>
        <mesh geometry={g.core} material={m.oldGas} />
        <mesh geometry={g.tube} material={m.oldGlass} renderOrder={3} />
        <lineSegments geometry={cracks.geo} material={crackMat} renderOrder={4} />
        <points geometry={sparks.geo} material={sparkMat} frustumCulled={false} />
      </group>
      <group ref={next}>
        <mesh geometry={g.core} material={m.newGas} renderOrder={1} />
        <mesh geometry={g.tube} material={m.newGlass} renderOrder={3} />
        <mesh geometry={g.core} material={m.newHalo} scale={[4, 1, 4]} renderOrder={4} />
      </group>
      <mesh ref={gapA} geometry={g.capsule} material={m.electrode} position={[0, len / 2, 0]} />
      <mesh ref={gapB} geometry={g.capsule} material={m.electrode} position={[0, -len / 2, 0]} />
    </group>
  );
}

// What sits inside the glass (the agent's core, the button's gas) renders outside the glass group,
// so it is in the refraction buffer and the glass bends it.
function SphereCore() {
  const core = useMemo(() => new THREE.MeshBasicMaterial({ color: COLORS.neon.clone(), toneMapped: false }), []);
  const halo = useMemo(() => { const h = haloMat(COLORS.neon, 0.3); setRange(h, 0, 1, 1); return h; }, []);
  useFrame(({ clock }) => {
    // At the end the closing wave leaves it a breathing ember, dimmer than the sign: the peak's marker in the long view.
    const end = story().i === 5 ? smooth(0.35, 0.8, progress(5)) : 0;
    const w = chapterWeight(4), breathe = 1 + 0.14 * Math.max(w, end) * Math.sin(clock.elapsedTime * 1.6); // slow breathing core (secondary action)
    core.color.copy(COLORS.neon).multiplyScalar((0.45 + 0.9 * w + 0.55 * end) * breathe);
  });
  return (
    <group position={SPHERE.center}>
      <mesh material={core}><sphereGeometry args={[SPHERE.r * 0.26, 32, 32]} /></mesh>
      <mesh material={halo} scale={1.6}><sphereGeometry args={[SPHERE.r * 0.26, 24, 24]} /></mesh>
    </group>
  );
}
function SphereGlass({ tier, buffer }: { tier: number; buffer?: THREE.Texture }) {
  return <mesh position={SPHERE.center}><sphereGeometry args={[SPHERE.r, 64, 64]} /><LiquidGlass tier={tier} buffer={buffer} ca={0.06} thickness={0.55} tint="#fff1ea" /></mesh>;
}
// The pill's neon: "Get in touch" lit like the JBM sign, lying on the pill's front face in the pill's own perspective
// (inside the glass the refraction smeared it at the end's distance). It renders inside the glass group, so it is hidden
// while the transmission pass captures the scene: the glass never refracts a second, distorted copy of it. PillLabel lays
// an invisible button over the pill, so it is a real control; hovering it brightens the neon.
let pillHot = false;
// The packet's light passes into the pill as it arrives: a flare over the hand-over's last stretch (while the packet fades
// out, see Comet) that settles early in the contact chapter. Without it the light simply vanished on arrival.
function pillArrival() {
  const s = story();
  return s.i === 4 && s.gap > 0 ? smooth(0.86, 1, s.gap) : s.i === 5 ? 1 - smooth(0.02, 0.14, progress(5)) : 0;
}
function PillGas() {
  const gl = useThree(st => st.gl);
  const tex = useMemo(() => {
    const c = document.createElement('canvas'); c.width = 2048; c.height = 512;
    const g = c.getContext('2d')!;
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = gl.capabilities.getMaxAnisotropy();
    const draw = () => {
      g.clearRect(0, 0, 2048, 512);
      g.font = '900 300px "Big Shoulders Display", "Arial Narrow", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#4F7BFF'; g.shadowBlur = 60; g.fillStyle = '#9FB6FF';
      for (let k = 0; k < 2; k++) g.fillText('GET IN TOUCH', 1024, 268);
      g.shadowBlur = 0; g.fillStyle = '#EAF0FF'; g.fillText('GET IN TOUCH', 1024, 268);
      t.needsUpdate = true;
    };
    draw(); document.fonts?.ready.then(draw); // redrawn once the display face has loaded
    return t;
  }, [gl]);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), [tex]);
  const hot = useRef(0);
  useFrame((_, dt) => {
    hot.current += ((pillHot ? 1 : 0) - hot.current) * (1 - Math.exp(-dt * 10));
    mat.color.setScalar(0.55 + 1.45 * chapterWeight(5) + 1.1 * pillArrival() + 0.7 * hot.current);
  });
  return <mesh position={[PILL.center.x, PILL.center.y, PILL.center.z + PILL.size[2] / 2 + 0.02]} material={mat}><planeGeometry args={[2.3, 0.575]} /></mesh>;
}

// The pill's body light: a soft argon glow inside the glass (outside the glass group, so the glass refracts it), which
// is what makes the clear pill visible at all; the words ride on its front face (PillGas).
function PillGlow() {
  const tex = useMemo(() => {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 256;
    const g = c.getContext('2d')!;
    g.shadowColor = '#4F7BFF'; g.shadowBlur = 70; g.fillStyle = 'rgba(79, 123, 255, 0.45)';
    g.beginPath(); g.roundRect(150, 84, 724, 88, 44); g.fill();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }, []);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), [tex]);
  useFrame(() => { mat.color.setScalar(0.45 + 1.35 * chapterWeight(5) + 0.9 * pillArrival()); });
  return <mesh position={PILL.center} material={mat}><planeGeometry args={[2.3, 0.575]} /></mesh>;
}

// The pill as a real button: an invisible hit area projected onto the pill every frame and sized to it (the words are the
// 3D neon in PillGas). It sits above the page's shade (a portal on body), and is live once the camera has pulled back and
// the pill lies clear of the copy and the form. Pressing it puts the visitor in the form's first field. It duplicates the
// form for pointer users only (tabIndex -1, aria-hidden), so assistive tech keeps the one real form.
let pillButton: HTMLButtonElement | null = null;
function PillLabel() {
  const { camera, size } = useThree();
  const tmp = useMemo(() => ({ c: new THREE.Vector3(), a: new THREE.Vector3(), b: new THREE.Vector3() }), []);
  useFrame(() => {
    const el = pillButton; if (!el) return;
    const w = chapterWeight(5) * smooth(0.45, 0.7, progress(5));
    tmp.c.copy(PILL.center).project(camera);
    const on = w > 0.02 && tmp.c.z < 1;
    el.style.opacity = on ? String(w) : '0';
    el.style.pointerEvents = on && w > 0.5 ? 'auto' : 'none';
    if (!on) return;
    // Sized to the pill as the camera sees it (its two ends, projected).
    tmp.a.copy(PILL.center).setX(PILL.center.x - PILL.size[0] / 2).project(camera);
    tmp.b.copy(PILL.center).setX(PILL.center.x + PILL.size[0] / 2).project(camera);
    const width = Math.hypot((tmp.b.x - tmp.a.x) / 2 * size.width, (tmp.b.y - tmp.a.y) / 2 * size.height);
    el.style.width = `${width.toFixed(1)}px`; el.style.height = `${Math.max(44, width * 0.3).toFixed(1)}px`;
    el.style.transform = `translate3d(${((tmp.c.x + 1) / 2) * size.width}px, ${((1 - tmp.c.y) / 2) * size.height}px, 0) translate(-50%, -50%)`;
  });
  return null;
}
const focusForm = () => document.querySelector<HTMLInputElement>('.contact-card input[name="name"]')?.focus();

// Agents: tool satellites orbit the core on tilted paths; a beam pulses from the core to each (secondary action).
function Satellites() {
  const nodes = useRef<(THREE.Mesh | null)[]>([]), beams = useRef<(THREE.Mesh | null)[]>([]);
  const tilts = useMemo(() => [new THREE.Euler(0.5, 0, 0.3), new THREE.Euler(-0.4, 0, -0.5), new THREE.Euler(0.15, 0, 1.1)], []);
  const nodeMat = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color('#FFB8A3').multiplyScalar(0.9), toneMapped: false }), []);
  const beamMats = useMemo(() => tilts.map(() => new THREE.MeshBasicMaterial({ color: COLORS.neon.clone().multiplyScalar(1.5), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })), [tilts]);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime * 0.45, w = chapterWeight(4);
    tilts.forEach((tilt, k) => {
      const a = t * (1 + k * 0.18) + k * 2.1, node = nodes.current[k], beam = beams.current[k];
      v.set(Math.cos(a) * 1.75, 0, Math.sin(a) * 1.75).applyEuler(tilt).add(SPHERE.center);
      if (node) { node.position.copy(v); node.scale.setScalar(w > 0.02 ? 1 : 0.0001); }
      if (beam) {
        beam.position.copy(SPHERE.center).lerp(v, 0.5);
        beam.quaternion.copy(quat(UP, v.clone().sub(SPHERE.center)));
        beam.scale.set(1, v.distanceTo(SPHERE.center), 1);
        beamMats[k].opacity = w * (0.12 + 0.3 * (0.5 + 0.5 * Math.sin(clock.elapsedTime * 3 + k * 2)));
      }
    });
  });
  return <>{tilts.map((_, k) => (
    <group key={k}>
      <mesh ref={el => { nodes.current[k] = el; }} material={nodeMat}><sphereGeometry args={[0.045, 16, 16]} /></mesh>
      <mesh ref={el => { beams.current[k] = el; }} material={beamMats[k]}><cylinderGeometry args={[0.008, 0.008, 1, 6]} /></mesh>
    </group>
  ))}</>;
}

// Hand-over: between two chapters a packet of light (bright head, fading tail) shoots down the pipe from one to the next,
// so the story visibly moves along the circuit instead of cutting.
const spineCurve = bentPath(mainSpine, BEND);
const handoffU = handoffs.map(([a, b]) => [uOnCurve(spineCurve, a), uOnCurve(spineCurve, b)] as const);
const spineLen = spineCurve.getLength(), reqLen = requestCurve.getLength();
const reqStartU = uOnCurve(spineCurve, requestCurve.getPointAt(0));
// Height of the hand-over packet right now, or null between hand-overs. The stack's fill and its slabs follow it.
function packetY(): number | null {
  const s = story();
  if (!(s.gap > 0 && s.gap < 1 && s.i < handoffU.length)) return null;
  const [a, b] = handoffU[s.i];
  return spineCurve.getPointAt(clamp01(a + (b - a) * smooth(0, 1, s.gap))).y;
}
const COMET_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uHead; uniform float uTail; uniform float uOn; uniform float uStrength;
varying vec3 vN; varying vec3 vV; varying vec2 vUv;
void main() {
  float t = (vUv.x - (uHead - uTail)) / uTail;
  if (uOn < 0.5 || t < 0.0 || t > 1.0) discard;
  float facing = abs(dot(normalize(vN), normalize(vV)));
  float k = pow(t, 2.4) + smoothstep(0.82, 1.0, t) * 1.6;
  vec3 c = uColor * k * (0.6 + 1.4 * pow(facing, 1.5)) + vec3(1.0) * pow(t, 12.0) * pow(facing, 4.0);
  gl_FragColor = vec4(c * uStrength, 1.0);
}`;
// The packet's glow fades toward the silhouette, like the gas halo.
const COMET_HALO_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uHead; uniform float uTail; uniform float uOn; uniform float uStrength;
varying vec3 vN; varying vec3 vV; varying vec2 vUv;
void main() {
  float t = (vUv.x - (uHead - uTail)) / uTail;
  if (uOn < 0.5 || t < 0.0 || t > 1.12) discard;
  float front = t > 1.0 ? 1.0 - smoothstep(1.0, 1.12, t) : 1.0; // soft glow just ahead of the head, no hard edge
  float g = pow(abs(dot(normalize(vN), normalize(vV))), 2.6) * (pow(min(t, 1.0), 2.0) + smoothstep(0.8, 1.0, min(t, 1.0))) * front * uStrength;
  gl_FragColor = vec4(uColor * g, g);
}`;
function Comet() {
  const parts = useMemo(() => {
    const mk = (frag: string, strength: number) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: frag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uColor: { value: COLORS.argon.clone() }, uHead: { value: 0 }, uTail: { value: 0.045 }, uOn: { value: 0 }, uStrength: { value: strength } },
    });
    return {
      core: tubeGeo(mainSpine, GAS_R * 0.95, 10), halo: tubeGeo(mainSpine, HALO_R * 1.05, 12), coreMat: mk(COMET_FRAG, 2.4), haloMat: mk(COMET_HALO_FRAG, 0.45),
      headGeo: new THREE.CapsuleGeometry(GAS_R * 0.85, 0.26, 6, 14), headMat: new THREE.MeshBasicMaterial({ color: new THREE.Color('#EAF0FF').multiplyScalar(3), toneMapped: false }),
    };
  }, []);
  const head = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const s = story();
    let on = s.gap > 0 && s.gap < 1 && s.i < handoffU.length;
    const [a, b] = on ? handoffU[s.i] : [0, 0];
    let u = clamp01(a + (b - a) * smooth(0, 1, s.gap));
    // In the request chapter the same packet carries the request: it rides the pulse front, so the light that
    // arrived from the stack never disappears, it simply keeps going.
    if (!on && s.i === 2 && s.gap === 0) {
      const pu = pulseU(progress(2), requestStops);
      if (pu < 0.995) { on = true; u = reqStartU + pu * reqLen / spineLen; }
    }
    const p = spineCurve.getPointAt(u);
    const color = p.y < -42 && p.y > -53.9 ? COLORS.neon : COLORS.argon;
    // Arriving, the packet fades out over its last stretch: its light passes into what it reached (the first slab, the
    // pill). Into the request chapter it does not: there it keeps going as the request's pulse.
    const fade = on && s.gap > 0 && s.i !== 1 ? 1 - smooth(0.86, 1, s.gap) : 1;
    [parts.coreMat, parts.haloMat].forEach(m => {
      m.uniforms.uOn.value = on ? 1 : 0; m.uniforms.uHead.value = u; m.uniforms.uColor.value.copy(color);
    });
    parts.coreMat.uniforms.uStrength.value = 2.4 * fade; parts.haloMat.uniforms.uStrength.value = 0.45 * fade;
    // A defined, white-hot head leading the packet, aligned with the pipe.
    const h = head.current;
    if (h) { h.visible = on && fade > 0.01; h.position.copy(p); h.quaternion.copy(quat(UP, spineCurve.getTangentAt(u))); h.scale.setScalar(Math.max(0.01, fade)); }
  });
  return <>
    <mesh geometry={parts.core} material={parts.coreMat} renderOrder={2} />
    <mesh ref={head} geometry={parts.headGeo} material={parts.headMat} renderOrder={2} />
    <mesh geometry={parts.halo} material={parts.haloMat} renderOrder={4} />
  </>;
}

// Depth for parallax you can see. Far: out-of-focus neon on a wall well behind the circuit (it slides slowly).
// Near: soft lights just in front of the camera's path (they rush past). Speeds come from where they sit.
function DepthLayers() {
  const disc = softDisc();
  const far = useMemo(() => {
    let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    return Array.from({ length: 16 }, (_, i) => {
      const z = -16 - rnd() * 18, x = (rnd() - 0.4) * 60, y = 6 - rnd() * 78, len = 4 + rnd() * 9, vertical = rnd() > 0.35;
      const pts = vertical ? [V(x, y, z), V(x, y - len, z)] : [V(x, y, z), V(x + len, y, z)];
      const mat = haloMat(y < -40 && y > -56 && i % 3 === 0 ? COLORS.neon : COLORS.argon, 0.5 + rnd() * 0.4);
      setRange(mat, 0, 1, 1);
      return { geo: tubeGeo(pts, 0.55, 10, 0), mat };
    });
  }, []);
  const near = useMemo(() => {
    let seed = 5; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    return Array.from({ length: 14 }, () => ({ pos: V(-1 + rnd() * 7, 4 - rnd() * 66, 3.5 + rnd() * 2.5), size: 0.18 + rnd() * 0.3, warm: rnd() > 0.8 }));
  }, []);
  useEffect(() => () => far.forEach(f => { f.geo.dispose(); f.mat.dispose(); }), [far]);
  return (
    <group>
      {far.map((f, i) => <mesh key={`far${i}`} geometry={f.geo} material={f.mat} />)}
      {near.map((n, i) => (
        <sprite key={`near${i}`} position={n.pos} scale={[n.size, n.size, 1]}>
          <spriteMaterial map={disc} color={n.warm ? COLORS.neon : new THREE.Color('#9FB6FF')} transparent opacity={0.13} blending={THREE.AdditiveBlending} depthWrite={false} />
        </sprite>
      ))}
    </group>
  );
}

// ---------- the intro's hand (Hand.tsx: an open-source rigged hand, fetched on a first visit only) ----------
const Hand = lazy(() => import('./Hand'));

// The intro (Blue). Enter: the hand rises at the right edge, palm out, fingers loosely clawed (slow in/out). Charge:
// particles spiral into an orb held before the palm, the claw tightens round it and the hand trembles, lit by the orb
// (anticipation, secondary action). Throw: a pull back, then a thrust; the orb is pushed up into the pipe just inside the right edge (arcs), narrows
// to the bore and slides left along the pipe and down, the light filling behind it (squash and stretch, slow out),
// while the hand relaxes and sinks away (follow-through).
function Intro() {
  const narrow = useThree(st => stackedLayout(st.size.width, st.size.height));
  const camera = useThree(st => st.camera);
  const place = narrow ? HAND.narrow : HAND.wide;
  const heroCurve = useMemo(() => bentPath(gasSegments.find(g => g.id === 'hero')!.pts, BEND), []);
  const hand = useRef<THREE.Group>(null);
  const pose = useRef<HandPose>({ grip: 0, open: 0, glow: 0 });
  const anchor = useRef<THREE.Object3D>(null);
  const light = useRef<THREE.PointLight>(null);
  const parts = useMemo(() => {
    let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const n = 320, start = new Float32Array(n * 3), aSeed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const th = rnd() * Math.PI * 2, ph = Math.acos(2 * rnd() - 1), r = 0.45 + rnd() * 0.7;
      start[i * 3] = r * Math.sin(ph) * Math.cos(th); start[i * 3 + 1] = r * Math.sin(ph) * Math.sin(th) * 0.7; start[i * 3 + 2] = r * Math.cos(ph) * 0.6;
      aSeed[i] = rnd();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aStart', new THREE.BufferAttribute(start, 3)); geo.setAttribute('aSeed', new THREE.BufferAttribute(aSeed, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uOrb: { value: new THREE.Vector3() }, uProg: { value: 0 }, uAlpha: { value: 0 } },
      vertexShader: /* glsl */`uniform vec3 uOrb; uniform float uProg; attribute vec3 aStart; attribute float aSeed; varying float vA;
        void main() {
          float k = pow(1.0 - uProg, 1.6);
          float a = uProg * (5.0 + aSeed * 3.0);
          vec3 o = aStart * k; o.xy = mat2(cos(a), -sin(a), sin(a), cos(a)) * o.xy;
          vec4 mv = modelViewMatrix * vec4(uOrb + o, 1.0);
          gl_PointSize = (0.6 + aSeed * 1.2) * (22.0 / -mv.z); vA = 0.35 + 0.65 * uProg;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`uniform float uAlpha; varying float vA;
        void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vec3(0.62, 0.74, 1.0) * 1.2, (0.5 - d) * 2.0 * vA * uAlpha * 0.8); }`,
    });
    return { geo, mat: m };
  }, []);
  const orb = useRef<THREE.Mesh>(null), glow = useRef<THREE.Mesh>(null), flash = useRef<THREE.Mesh>(null);
  const orbMat = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color('#BFD0FF').multiplyScalar(2.6), toneMapped: false }), []);
  const glowMat = useMemo(() => { const h = haloMat(COLORS.argon, 0.9); setRange(h, 0, 1, 1); return h; }, []);
  const flashMat = useMemo(() => { const h = haloMat(COLORS.argon, 1.2); setRange(h, 0, 1, 0); return h; }, []);
  const tmp = useMemo(() => ({ tip: new THREE.Vector3(), wrist: new THREE.Vector3(), hit: new THREE.Vector3(), ndc: new THREE.Vector3(), launch: new THREE.Vector3(), ctrl: new THREE.Vector3(), toHit: new THREE.Vector3(), launched: false }), []);

  useFrame(() => {
    const t = introTime(), h = hand.current, o = orb.current, g = glow.current, fl = flash.current;
    if (!h || !o || !g || !fl) return;
    const live = t >= 0 && t < T_END + 0.6;
    h.visible = live && t < T.hit + 1.0;
    o.visible = g.visible = live && t >= T.charge - 0.1 && t < T_END;
    fl.visible = live && t >= T.hit && t < T.hit + 0.5;
    parts.mat.uniforms.uAlpha.value = live && t < T.throw ? smooth(T.charge - 0.1, T.charge + 0.2, t) : 0;
    if (!live) return;

    // Hand: position (enter, tremble, wind-up, thrust, exit) and orientation (back of the hand to the camera, 3/4 turn).
    // The wrist sits on a ray through a point at the lower right of the screen, so the hand hugs the right edge at any aspect.
    const s = place.scale, ease = (v: number) => 1 - Math.pow(1 - clamp01(v), 3);
    const charge = clamp01((t - T.charge) / (T.wind - T.charge));
    const wind = smooth(T.wind, T.throw, t) * (1 - smooth(T.throw, T.throw + 0.12, t));
    const thrust = ease((t - T.throw) / (T.hit - T.throw));
    tmp.wrist.set(place.ndc[0], place.ndc[1], 0.5).unproject(camera).sub(camera.position).normalize().multiplyScalar(place.dist).add(camera.position);
    // Entry: the point on the top run that sits ENTRY_NDC_X across the screen (bisection; screen x grows with world x).
    if (!tmp.launched) {
      let lo = 4.5 + BEND, hi = 10;
      for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (tmp.ndc.set(mid, HERO_TOP_Y, 0).project(camera).x < ENTRY_NDC_X) lo = mid; else hi = mid; }
      tmp.hit.set(lo, HERO_TOP_Y, 0);
    }
    tmp.toHit.copy(tmp.hit).sub(tmp.wrist).normalize();
    h.position.copy(tmp.wrist).add(V(0.9 * s, -2.6 * s, 0).multiplyScalar(1 - ease(t / T.enter)));
    h.position.x += Math.sin(t * 53) * 0.014 * charge * s; h.position.y += Math.sin(t * 61 + 1) * 0.014 * charge * s;
    h.position.addScaledVector(tmp.toHit, (-0.3 * wind + 0.4 * thrust) * s);
    h.position.add(V(0.8 * s, -4 * s, 0).multiplyScalar(Math.pow(smooth(T.hit + 0.15, T.hit + 0.95, t), 2)));
    h.scale.setScalar(s);
    h.lookAt(camera.position);
    h.rotateY(Math.PI - 0.5); h.rotateZ(0.06 + 0.1 * wind - 0.16 * thrust); h.rotateX(-0.18 * wind + 0.28 * thrust); // palm out, fingers up

    // Fingers: the claw forms as the hand rises and tightens while it charges; on the release they fling open, then settle.
    const p = pose.current;
    p.grip = 0.35 * smooth(0.2, T.charge, t) + 0.65 * charge;
    p.open = smooth(T.throw - 0.02, T.throw + 0.12, t) * (1 - 0.6 * smooth(T.hit + 0.2, T.hit + 0.9, t));
    p.glow = charge * (1 - smooth(T.throw, T.hit, t));

    // Orb: charges at the crossed fingertips, squashes on the wind-up, is pushed up into the pipe, then slides left along it
    // and down, leading the light (it is the head of the fill).
    h.updateMatrixWorld(true);
    if (anchor.current) anchor.current.getWorldPosition(tmp.tip); else tmp.tip.copy(h.position).add(V(0, 1.3 * s, 0));
    tmp.tip.addScaledVector(camera.position.clone().sub(tmp.tip).normalize(), 0.05 * s);
    let pos = tmp.tip, dir = V(0, 1, 0), stretch = 1;
    if (t < T.throw) tmp.launched = false;
    else {
      if (!tmp.launched) {
        tmp.launched = true; tmp.launch.copy(tmp.tip); tmp.ctrl.copy(tmp.launch).lerp(tmp.hit, 0.5).add(V(0.25, 0.2, 0.3));
        hitU = uOnCurve(heroCurve, tmp.hit);
      }
      if (t < T.hit) {
        const lin = clamp01((t - T.throw) / (T.hit - T.throw)), k = 0.85 * ease(lin) + 0.15 * lin;
        const bez = (u: number) => tmp.launch.clone().multiplyScalar((1 - u) * (1 - u)).addScaledVector(tmp.ctrl, 2 * (1 - u) * u).addScaledVector(tmp.hit, u * u);
        pos = bez(k); dir = bez(Math.min(1, k + 0.02)).sub(pos);
        if (dir.lengthSq() < 1e-8) dir = tmp.hit.clone().sub(tmp.launch);
        stretch = 1 + 1.4 * Math.sin(Math.PI * lin);
      } else { // inside the pipe: squeezed to the bore, stretched along it while it runs, slowing as it goes (slow out)
        const u = clamp01(hitU + (1 - hitU) * introFill());
        pos = heroCurve.getPointAt(u); dir = heroCurve.getTangentAt(u);
        stretch = 1 + 1.6 * (1 - smooth(0.2, 1, introFill()));
      }
    }
    const squash = 1 - 0.28 * wind;
    const bore = 1 - 0.62 * smooth(T.hit - 0.06, T.hit + 0.1, t); // the orb narrows to enter the tube
    const grow = smooth(T.charge - 0.1, T.wind - 0.2, t) * (1 + 0.08 * Math.sin(t * 24) * charge) * bore * (1 - smooth(T_END - 0.25, T_END, t));
    const r = 0.17 * s * grow, side = r / squash / Math.sqrt(stretch);
    o.position.copy(pos); g.position.copy(pos);
    o.quaternion.copy(quat(UP, dir)); g.quaternion.copy(o.quaternion);
    o.scale.set(side, r * squash * stretch, side);
    g.scale.copy(o.scale).multiplyScalar(2.6);
    parts.mat.uniforms.uOrb.value.copy(pos); parts.mat.uniforms.uProg.value = charge;
    // The orb is the hand's light: it lights the palm and fingers from in front while it is held.
    if (light.current) { light.current.position.copy(pos); light.current.intensity = 0.7 * grow * (t < T.hit ? 1 : 0.2); }

    // Impact: a short flare where the orb enters the pipe.
    const fk = clamp01((t - T.hit) / 0.5);
    fl.position.copy(tmp.hit); fl.scale.setScalar(0.25 + 0.9 * fk); setRange(flashMat, 0, 1, (1 - fk) * 1.4);
  });
  if (introSeen || prefersReducedMotion()) return null;
  return <>
    <group ref={hand} visible={false}>
      <Suspense fallback={null}><Hand pose={pose} anchor={anchor} /><ReadySignal /></Suspense>{/* the loader waits for the hand */}
    </group>
    <pointLight ref={light} color="#C8D4FF" intensity={0} distance={8} decay={2} />
    <points geometry={parts.geo} material={parts.mat} frustumCulled={false} />
    <mesh ref={glow} material={glowMat} visible={false}><sphereGeometry args={[1, 24, 24]} /></mesh>
    <mesh ref={orb} material={orbMat} visible={false}><sphereGeometry args={[1, 32, 32]} /></mesh>
    <mesh ref={flash} material={flashMat} visible={false}><sphereGeometry args={[1, 24, 24]} /></mesh>
  </>;
}

// Tells the loader the scene has drawn a few frames (shaders compiled), so it can lift.
function ReadySignal() {
  const n = useRef(0);
  useFrame(() => { if (++n.current === 3) setSceneReady(); });
  return null;
}

// Read-only valve on the agent's line.
function Valve() {
  return <mesh position={VALVE} rotation={[Math.PI, 0, 0]}><coneGeometry args={[0.085, 0.17, 20]} /><meshBasicMaterial color="#F1ECE4" /></mesh>;
}
function PillGlass({ tier, buffer }: { tier: number; buffer?: THREE.Texture }) {
  return <RoundedBox position={PILL.center} args={PILL.size} radius={0.3} smoothness={6}><LiquidGlass tier={tier} buffer={buffer} ca={0.1} thickness={0.35} distortion={0} /></RoundedBox>;
}

// Station labels follow their chapter: shown while it plays, hidden otherwise.
function Stations() {
  useFrame(() => {
    const seated = swapState(progress(3)).seated;
    stations.forEach((s, i) => setLabel(`st-${i}`, s.pos, chapterWeight(s.chapter) * (s.chapter === 3 && !seated ? 0 : 1)));
  });
  return null;
}

// Floating dust catching the light: near the camera it drifts past fast, far back it barely moves (parallax). It stirs
// only when the page scrolls (its drift is driven by scroll, not time), so a still page is still; far specks fade out,
// so the end's long view up the circuit is not a bunched cloud.
function Dust() {
  const reduce = useMemo(prefersReducedMotion, []);
  const mat = useMemo(() => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */`uniform float uTime; attribute float aSize; varying float vNear;
      void main() { vec3 p = position; p.y += sin(uTime * 0.18 + p.x * 1.7) * 0.25; p.x += cos(uTime * 0.13 + p.y) * 0.12;
        vec4 mv = modelViewMatrix * vec4(p, 1.0); vNear = 1.0 - smoothstep(18.0, 40.0, -mv.z);
        gl_PointSize = min(7.0, aSize * (160.0 / -mv.z)); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`varying float vNear; void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vec3(0.7, 0.8, 1.0), (0.5 - d) * 0.4 * vNear); }`,
  }), []);
  const geo = useMemo(() => {
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const n = 520, pos = new Float32Array(n * 3), size = new Float32Array(n);
    for (let i = 0; i < n; i++) { pos[i * 3] = -6 + rnd() * 16; pos[i * 3 + 1] = 7 - rnd() * 70; pos[i * 3 + 2] = -0.3 + rnd() * 6.5; size[i] = 0.6 + rnd() * 1.6; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSize', new THREE.BufferAttribute(size, 1)); return g;
  }, []);
  useFrame(() => { mat.uniforms.uTime.value = reduce ? 0 : window.scrollY * 0.004; });
  return <points geometry={geo} material={mat} frustumCulled={false} />;
}

// Camera: follows the story pose for the current scroll position, damped (slow in/out, follow-through), with a small cursor tilt.
function Rig() {
  const { camera, size } = useThree();
  const reduce = useMemo(prefersReducedMotion, []);
  const cur = useRef<{ pos: THREE.Vector3; target: THREE.Vector3; roll: number } | null>(null);
  const tilt = useRef({ x: 0, y: 0, tx: 0, ty: 0 });
  useEffect(() => {
    if (!finePointer() || reduce) return;
    const onMove = (e: PointerEvent) => { tilt.current.tx = e.clientX / window.innerWidth - 0.5; tilt.current.ty = e.clientY / window.innerHeight - 0.5; };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [reduce]);
  const lastY = useRef(window.scrollY), spd = useRef(0);
  useFrame((_, dt) => {
    const narrow = stackedLayout(size.width, size.height), s = story();
    // Scroll speed (px per second, normalised), smoothed so it rises fast and settles slowly.
    const y = window.scrollY, v = Math.min(1, Math.abs(y - lastY.current) / Math.max(dt, 1 / 120) / 4000); lastY.current = y;
    spd.current += (v - spd.current) * (v > spd.current ? 0.35 : 0.06);
    setScrollSpeed(reduce ? 0 : spd.current);
    const cam = camera as THREE.PerspectiveCamera, fov = FOV + 4 * scrollSpeed(); // a slight lens kick on fast scrolls
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    const pulse = requestCurve.getPointAt(clamp01(pulseU(progress(2), requestStops)));
    const at = (i: number, p: number) => chapterPose(i, p, narrow, pulse);
    let goal = at(s.i, s.p);
    if (s.gap > 0 && s.i < 5) {
      const b = at(s.i + 1, 0), t = smooth(0, 1, s.gap);
      goal = { pos: goal.pos.lerp(b.pos, t), target: goal.target.lerp(b.target, t), roll: (goal.roll ?? 0) * (1 - t) + (b.roll ?? 0) * t };
      // Follow the packet of light down the pipe, strongest mid-way so both ends meet their chapter's framing.
      const [ua, ub] = handoffU[s.i];
      const head = spineCurve.getPointAt(clamp01(ua + (ub - ua) * t));
      const d = goal.pos.distanceTo(goal.target), want = head.y + (narrow ? 0.26 : 0.02) * d;
      const dy = (want - goal.target.y) * Math.sin(Math.PI * s.gap) * 0.85;
      goal.pos.y += dy; goal.target.y += dy;
    }
    const roll = goal.roll ?? 0;
    if (!cur.current || reduce) cur.current = { pos: goal.pos.clone(), target: goal.target.clone(), roll };
    else { const k = 1 - Math.exp(-dt * 5); cur.current.pos.lerp(goal.pos, k); cur.current.target.lerp(goal.target, k); cur.current.roll += (roll - cur.current.roll) * k; }
    const t = tilt.current, kt = 1 - Math.exp(-dt * 4); t.x += (t.tx - t.x) * kt; t.y += (t.ty - t.y) * kt;
    camera.position.copy(cur.current.pos).add(V(t.x * 0.6, -t.y * 0.4, 0));
    camera.up.set(Math.sin(cur.current.roll), Math.cos(cur.current.roll), 0);
    camera.lookAt(cur.current.target);
  });
  return null;
}

function TransmissionBuffer({ glass, onBuffer }: { glass: RefObject<THREE.Group | null>; onBuffer: (t: THREE.Texture) => void }) {
  const fbo = useFBO(1024, 1024);
  useEffect(() => onBuffer(fbo.texture), [fbo, onBuffer]);
  useFrame(({ gl, scene, camera }) => {
    const g = glass.current; if (!g) return;
    g.visible = false; gl.setRenderTarget(fbo); gl.clear(); gl.render(scene, camera); gl.setRenderTarget(null); g.visible = true;
  });
  return null;
}

function World({ tier, labelEls }: { tier: number; labelEls: RefObject<(HTMLSpanElement | null)[]> }) {
  const glass = useRef<THREE.Group>(null);
  const [buffer, setBuffer] = useState<THREE.Texture>();
  const radial = tier === 0 ? 12 : 20;
  return (
    <>
      <Rig />
      <ambientLight intensity={0.35} />
      <directionalLight position={[-4, 6, 8]} intensity={0.9} />
      <Circuit radial={radial} />
      <Swap radial={radial} />
      <Dust />
      <DepthLayers />
      <Stations />
      <SphereCore />
      <Satellites />
      <Comet />
      {introSeen || prefersReducedMotion() ? <ReadySignal /> : <Intro />}
      <Valve />
      {tier >= 1 && <TransmissionBuffer glass={glass} onBuffer={setBuffer} />}
      <group ref={glass}>
        <Slabs tier={tier} buffer={buffer} />
        <SphereGlass tier={tier} buffer={buffer} />
        <PillGlass tier={tier} buffer={buffer} />
        <PillGas />{/* in the glass group: hidden from the transmission pass, so the pill never refracts its own words */}
      </group>
      <PillGlow />
      <LabelProjector els={labelEls} />
      <PillLabel />
    </>
  );
}

// ?q=0|1|2 pins the quality tier (for testing on a given device); otherwise it adapts to the measured frame rate.
const forcedTier = (() => { const q = new URLSearchParams(location.search).get('q'); return q !== null && /^[0-2]$/.test(q) ? Number(q) : null; })();

// Desktops never drop below tier 1 on their own: tier 0 unmounts the bloom and the glass, and losing them mid-visit reads as
// the page breaking. Phones may still fall to tier 0.
const TIER_FLOOR = finePointer() ? 1 : 0;

export default function Scene() {
  const [adaptive, setTier] = useState(1);
  const tier = forcedTier ?? adaptive;
  const [ready, setReady] = useState(false);
  const labelEls = useRef<(HTMLSpanElement | null)[]>([]);
  const dpr = Math.min([1.25, 1.5, 2][tier], window.devicePixelRatio || 1);
  return (
    <div className={`scene${ready ? ' ready' : ''}`} aria-hidden="true">
      <Canvas dpr={dpr} gl={{ antialias: true, powerPreference: 'high-performance', alpha: false }}
        camera={{ fov: FOV, near: 0.1, far: 220, position: [6, 2, 10] }}
        onCreated={() => requestAnimationFrame(() => setReady(true))}>
        <color attach="background" args={['#0D0E12']} />
        <fog attach="fog" args={['#0D0E12', 16, 60]} />
        <PerformanceMonitor flipflops={3} onIncline={() => setTier(t => Math.min(2, t + 1))} onDecline={() => setTier(t => Math.max(TIER_FLOOR, t - 1))} onFallback={() => setTier(TIER_FLOOR)} />
        <World tier={tier} labelEls={labelEls} />
        {tier >= 1 && <Suspense fallback={null}><Effects /></Suspense>}
      </Canvas>
      <div className="labels">
        {labelDefs.map((d, i) => (
          <span key={d.id} className="label-anchor" ref={el => { labelEls.current[i] = el; }}><span className={d.cls}>{d.text}</span></span>
        ))}
        {createPortal(<button type="button" className="pill-cta" tabIndex={-1} aria-hidden="true" ref={el => { pillButton = el; }} onClick={focusForm}
          onPointerEnter={() => { pillHot = true; }} onPointerLeave={() => { pillHot = false; }}>Get in touch</button>, document.body)}
      </div>
    </div>
  );
}
