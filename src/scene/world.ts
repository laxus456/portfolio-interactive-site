import * as THREE from 'three';
import { smooth, clamp01 } from '../scroll';

// The 3D world: one continuous neon circuit running down through six "rooms", one per chapter.
// Units are arbitrary; rooms sit about 12 units apart vertically. Glass runs only break at a gas
// change (splice: two electrodes and a cable) or at the upgrade swap, which closes when the new segment seats.

export type Gas = 'argon' | 'neon';
export const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);
export const BEND = 0.6;
export const WALL_Z = -0.62;
export const COLORS: Record<Gas, THREE.Color> = { argon: new THREE.Color('#4F7BFF'), neon: new THREE.Color('#FF5A36') };

// Hero intro (Blue): a hand at the right edge charges an orb, then pushes it into the pipe where the pipe comes in off
// the right edge; the orb slides left along the pipe and down, filling it behind it. The hand is placed in screen space
// (normalised device coords at a distance from the camera) and the entry point is solved on the top run at run time
// (ENTRY_NDC_X across the screen), so both hug the right edge at every aspect ratio.
export const HERO_TOP_Y = 3.2;
export const ENTRY_NDC_X = 0.8;
// The wrist sits just below the bottom edge so the model's cut-off wrist never shows.
export const HAND = { wide: { ndc: [0.94, -1.14] as const, dist: 5, scale: 0.7 }, narrow: { ndc: [0.86, -1.1] as const, dist: 9, scale: 0.85 } };

export const glassRuns: THREE.Vector3[][] = [
  [V(10, HERO_TOP_Y), V(4.5, HERO_TOP_Y), V(4.5, -1.5), V(1.5, -1.5), V(1.5, -23.5), V(-2.5, -23.5), V(-2.5, -26), V(1.5, -26), V(1.5, -34.6)],
  [V(1.5, -37.4), V(1.5, -41.8)],
  [V(1.5, -42.2), V(1.5, -45.1)],
  [V(1.5, -46.9), V(1.5, -48), V(3.5, -48), V(3.5, -53.8)],
  [V(3.5, -54.2), V(3.5, -57), V(1.2, -57)],
];
export const stubs: [THREE.Vector3, THREE.Vector3][] = [[V(1.5, -21.4), V(4.6, -21.4)], [V(1.5, -22.5), V(4.6, -22.5)]];
export const splices: [THREE.Vector3, THREE.Vector3][] = [[V(1.5, -41.8), V(1.5, -42.2)], [V(3.5, -53.8), V(3.5, -54.2)]];

// Gas segments are the units that light up. They sit inside the glass and meet on straight stretches.
export type GasId = 'hero' | 'skills' | 'request' | 'stubA' | 'stubB' | 'upTop' | 'upBottom' | 'agentsA' | 'agentsB' | 'contact' | 'mono';

// JBM monogram: the circuit signs off. A branch leaves the contact run and bends into the J; the B and M are their
// own tubes, joined by dark painted returns the way real neon letters are. It lights last in the final wave.
const MX = 6.6, MB = -58.8;
export const monogram: THREE.Vector3[][] = [
  [V(3.5, -55.2), V(MX + 2.0, -55.2), V(MX + 2.0, MB), V(MX, MB), V(MX, MB + 0.9)],      // J, fed from the circuit
  [V(MX + 2.9, MB), V(MX + 2.9, MB + 3.4)],                                                  // B stem
  [V(MX + 2.9, MB + 3.4), V(MX + 4.4, MB + 3.4), V(MX + 4.4, MB + 1.8), V(MX + 2.9, MB + 1.8)], // B upper bowl
  [V(MX + 2.9, MB + 1.8), V(MX + 4.8, MB + 1.8), V(MX + 4.8, MB), V(MX + 2.9, MB)],         // B lower bowl
  [V(MX + 5.8, MB), V(MX + 5.8, MB + 3.4), V(MX + 6.9, MB + 1.5), V(MX + 8.0, MB + 3.4), V(MX + 8.0, MB)], // M
];
export const monogramReturns: THREE.Vector3[][] = [
  [V(MX, MB + 0.9), V(MX, MB - 0.6), V(MX + 2.9, MB - 0.6), V(MX + 2.9, MB)],
  [V(MX + 2.9, MB), V(MX + 2.9, MB - 0.6), V(MX + 5.8, MB - 0.6), V(MX + 5.8, MB)],
];
export const MONOGRAM_CENTER = V(MX + 4, MB + 1.7);
export const gasSegments: { id: GasId; gas: Gas; pts: THREE.Vector3[]; order: number; letter?: number }[] = [
  { id: 'hero', gas: 'argon', order: 0, pts: [V(10, HERO_TOP_Y), V(4.5, HERO_TOP_Y), V(4.5, -1.5), V(1.5, -1.5), V(1.5, -6)] }, // runs in off the right edge
  { id: 'skills', gas: 'argon', order: 1, pts: [V(1.5, -6), V(1.5, -17.5)] },
  { id: 'request', gas: 'argon', order: 2, pts: [V(1.5, -17.5), V(1.5, -23.5), V(-2.5, -23.5), V(-2.5, -26), V(1.5, -26), V(1.5, -29)] },
  { id: 'stubA', gas: 'argon', order: 2, pts: stubs[0] },
  { id: 'stubB', gas: 'argon', order: 2, pts: stubs[1] },
  { id: 'upTop', gas: 'argon', order: 3, pts: [V(1.5, -29), V(1.5, -34.6)] },
  { id: 'upBottom', gas: 'argon', order: 4, pts: [V(1.5, -37.4), V(1.5, -41.8)] },
  { id: 'agentsA', gas: 'neon', order: 5, pts: [V(1.5, -42.2), V(1.5, -45.1)] },
  { id: 'agentsB', gas: 'neon', order: 6, pts: [V(1.5, -46.9), V(1.5, -48), V(3.5, -48), V(3.5, -53.8)] },
  { id: 'contact', gas: 'argon', order: 7, pts: [V(3.5, -54.2), V(3.5, -57), V(1.2, -57)] },
  ...monogram.map((pts, k) => ({ id: 'mono' as const, gas: 'argon' as const, order: 8, pts, letter: [0, 1, 1, 1, 2][k] })), // J, B (three strokes), M
];
export const GAS_ORDER_MAX = 8;

// Skills: six liquid-glass slabs stacked on the tube, one per layer.
export const SLAB_Y = [-8.4, -9.6, -10.8, -12, -13.2, -14.4];
export const SKILLS_TOP = -6, SKILLS_LEN = 11.5;
export const slabU = (y: number) => (SKILLS_TOP - y) / SKILLS_LEN; // position along the skills gas segment

// Upgrades: the swap gap and its two segments.
export const SWAP = { top: -34.6, bottom: -37.4, x: 1.5 };
// Agents: the glass sphere on the line.
export const SPHERE = { center: V(1.5, -46), r: 0.9 };
// Contact: the glass button the circuit ends in.
// The circuit ends at the pill 2 units in from where it first did, so the end's long view keeps the pill and its words
// inside the frame instead of on its edge.
export const PILL = { center: V(-0.35, -57), size: [2.6, 0.72, 0.5] as [number, number, number] };
export const END = V(1.2, -57);

// The whole spine as one polyline (gaps at the swap and splices are on straight runs, so joining them is safe).
export const mainSpine: THREE.Vector3[] = glassRuns.flat();
// Hand-overs: in the screen between two chapters, a packet of light shoots down the pipe from one to the next.
export const handoffs: [THREE.Vector3, THREE.Vector3][] = [
  [V(4.5, 1.6), V(1.5, SLAB_Y[0])],                         // hero → the first slab of the stack
  [V(1.5, SLAB_Y[SLAB_Y.length - 1]), V(1.5, -17.5)],        // stack → where the request's pulse starts
  [V(1.5, -29), V(1.5, SWAP.top - 0.2)],                     // request → the segment that needs upgrading (starts where the request's pulse ends)
  [V(1.5, SWAP.bottom), V(1.5, SPHERE.center.y + SPHERE.r)], // upgrades → the agent
  [V(3.5, -51), END],                                        // agents → the glass button
];
export const VALVE = V(3.5, -51.4);

export type Side = 'left' | 'right' | 'above' | 'below';
export interface Station { pos: THREE.Vector3; label: string; side: Side; chapter: number }
export const stations: Station[] = [
  // How a request moves, in the order the pulse reaches them: one save, end to end (Jan's flow, 2026-11-29). The API writes
  // the record and stores the file (the two side branches); the upload's S3 event runs a Lambda that resizes the image
  // (AWS's usual pattern; the event is routed by EventBridge, not named here), CloudFront serves its link, and the API
  // sends the WhatsApp.
  { pos: V(1.5, -19.6), label: 'Laravel API · ECS', side: 'right', chapter: 2 },
  { pos: V(3.05, -21.4), label: 'PostgreSQL', side: 'above', chapter: 2 },
  { pos: V(3.05, -22.5), label: 'S3', side: 'above', chapter: 2 },
  { pos: V(-0.5, -23.5), label: 'Lambda · resize', side: 'above', chapter: 2 },
  { pos: V(-2.5, -24.75), label: 'CloudFront', side: 'left', chapter: 2 },
  { pos: V(-0.5, -26), label: 'Twilio · WhatsApp', side: 'below', chapter: 2 },
  { pos: V(1.5, -36), label: 'PHP 8.5 · Laravel 13', side: 'right', chapter: 3 },
  { pos: V(2.6, -46), label: 'AgentCore', side: 'right', chapter: 4 },
  { pos: V(3.5, -49.4), label: 'MCP tool · API Gateway', side: 'right', chapter: 4 },
  { pos: V(3.6, -51.4), label: 'Read-only', side: 'right', chapter: 4 },
];

// ---------- choreography ----------
export interface Pose { pos: THREE.Vector3; target: THREE.Vector3; roll?: number }
const ease = (t: number) => smooth(0, 1, t);
const lerpV = (a: THREE.Vector3, b: THREE.Vector3, t: number) => a.clone().lerp(b, t);
const orbit = (subject: THREE.Vector3, theta: number, r: number, up: number) => subject.clone().add(V(r * Math.sin(theta), up, r * Math.cos(theta)));

// Frame the subject on the right half on desktop (copy is on the left), and lower on phones (copy is on top).
// lift: how far below centre the subject sits on phones (more when the chapter's copy is long, like skills).
// back: how much farther the camera stands on phones, so the subject fits the narrow width.
function frame(subject: THREE.Vector3, pos: THREE.Vector3, narrow: boolean, lift = 0.26, shift = 0.3, back = 1.38): Pose {
  const d = pos.distanceTo(subject);
  if (narrow) {
    const p = subject.clone().add(pos.clone().sub(subject).multiplyScalar(back));
    return { pos: p, target: subject.clone().add(V(0, lift * d, 0)) };
  }
  return { pos, target: subject.clone().add(V(-shift * d, 0.02 * d, 0)) };
}

// Pulse position along the request run, pausing briefly at each station (slow in, slow out).
export function pulseU(p: number, stops: number[]) {
  const n = stops.length;
  const seg = Math.min(n - 1, Math.floor(p * n)), local = p * n - seg;
  const from = seg === 0 ? 0 : stops[seg - 1], to = stops[seg];
  return from + (to - from) * smooth(0.12, 0.85, local);
}

export function chapterPose(i: number, p: number, narrow: boolean, pulse: THREE.Vector3): Pose {
  switch (i) {
    case 0: { // hero: 3/4 view of the tube entering from the dark, drifting down toward the stack
      const subject = lerpV(V(3.3, 1.2), V(1.5, -4.2), ease(p));
      return frame(subject, subject.clone().add(lerpV(V(6.2, 1.6, 9.5), V(4.2, 1, 8.5), ease(p))), narrow);
    }
    case 1: { // skills: orbit down the stack, level with the active slab
      const a = p * (SLAB_Y.length - 1), y = SLAB_Y[0] - 1.2 * a;
      // Phones: stand back far enough for a whole slab (3.4 wide) to fit, with the active one about three quarters down,
      // just below the layer list.
      return frame(V(1.5, y), orbit(V(1.5, y), 0.62 - 0.38 * p, 8.6, 1.9), narrow, 0.33, 0.2, 1.72);
    }
    case 2: // request: ride beside the pulse
      return frame(pulse, pulse.clone().add(V(3.2, 1.3, 8)), narrow);
    case 3: { // upgrades: swing round the swap
      const s = V(1.5, -36);
      return frame(s, orbit(s, 0.72 - 0.36 * p, 8.2, 1.1), narrow);
    }
    case 4: { // agents: orbit the glass sphere, then follow the gas to the API
      const subject = lerpV(SPHERE.center, V(3, -49.5), smooth(0.55, 1, p));
      return frame(subject, orbit(subject, 0.95 - 1.25 * p, 6.6, 0.8), narrow);
    }
    default: { // contact: start close on the glass button, then settle low beside the JBM sign looking back up the whole lit
      // circuit as it recedes into depth: near things big, far things small, so the frame fills instead of showing a thin line.
      const e = ease(p);
      // Desktop: the pill is centred (little shift), so it sits in the gap between the copy tile and the form, not behind the form.
      const start = frame(V(0.4, -56.9), V(3.4, -56.2, 6.4), narrow, 0.26, 0.06);
      // End poses solved numerically: JBM large across the lower frame, the circuit climbing to the hero at the top.
      const endPos = narrow ? V(14.7, -88.2, 20.2) : V(14, -72, 10), endTarget = narrow ? V(8, -49, 0) : V(6, -49, 0);
      return { pos: start.pos.lerp(endPos, e), target: start.target.lerp(endTarget, e), roll: (narrow ? -0.3 : -0.25) * e };
    }
  }
}

// Upgrade swap, scrubbed by chapter progress p. Until 0.12 the old segment is visibly failing (exaggeration).
export function swapState(p: number) {
  const out = smooth(0.12, 0.5, p), inn = smooth(0.42, 0.74, p);
  const failing = 1 - smooth(0.1, 0.42, p);
  const seat = clamp01((p - 0.7) / 0.08);
  return {
    oldPos: V(2.8 * out, 0.35 * Math.sin(Math.PI * out), 2.2 * Math.sin(Math.PI * out) + 0.4 * out), // lifts along an arc
    oldRot: 0.55 * out,
    oldOpacity: 1 - 0.55 * out,
    newPos: V(-0.6 * (1 - inn), 0.25 * (1 - inn), -3.4 * (1 - inn)),
    newScaleY: 1 + 0.06 * Math.sin(Math.PI * seat), // squash as it seats
    newVisible: inn > 0.001,
    gapOpen: out > 0.02 && inn < 0.999,
    seated: p > 0.74,
    flash: Math.max(0, 1 - Math.abs(p - 0.76) / 0.05), // electrodes flash at the seat (exaggeration)
    failing,
  };
}
