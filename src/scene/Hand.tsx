import { useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, type RefObject } from 'react';
import * as THREE from 'three';

// The intro's hand: the open-source WebXR generic hand (MIT License, Copyright (c) 2019 Amazon; the notice ships beside
// the model in public/hand/LICENSE.md), posed by forward kinematics. Its 25 joints are flat children of the armature,
// placed in armature space (metres): the fingers run along -y, the palm faces -x, the thumb points along -z.
// Loaded in its own chunk, on a first visit only.
export interface HandPose { grip: number; open: number; glow: number }

const URL = '/hand/right.glb';
const FINGERS = ['index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'];
const PARTS = ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'];
const THUMB = ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'];
const DEG = Math.PI / 180;
// Degrees per pose. fingers: flex at the knuckle, middle and end joints (positive curls toward the palm); spread: at the
// knuckle, about the palm's normal; thumb: flex at its three joints. Relaxed on the way in; grip is the claw that
// tightens round the orb (after the reference art); open is the release, fingers flung wide as the orb goes.
const POSES = {
  relaxed: { fingers: [[12, 18, 10], [10, 16, 10], [14, 20, 12], [18, 22, 14]], spread: [4, 0, -4, -9], thumb: [8, 8, 6] },
  grip: { fingers: [[30, 48, 30], [24, 42, 28], [34, 52, 32], [42, 58, 36]], spread: [8, 1, -6, -14], thumb: [22, 18, 24] },
  open: { fingers: [[-6, 4, 2], [-4, 2, 2], [-6, 4, 2], [-8, 6, 4]], spread: [15, 2, -12, -24], thumb: [-14, -4, 0] },
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
// Fingers up the group's +y with the back of the hand on its +z (the frame Intro orients), wrist at the origin.
const BASIS = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0));
const SCALE = 11;

interface Chain { bones: THREE.Bone[]; p: THREE.Vector3[]; q: THREE.Quaternion[]; axes: THREE.Vector3[] }

export default function Hand({ pose, anchor }: { pose: RefObject<HandPose>; anchor: RefObject<THREE.Object3D | null> }) {
  const { scene } = useGLTF(URL, false);
  // Dark skin lit by the orb: a blue sheen on the grazing edges (the rim light in the reference art), a clear coat for
  // the white highlights, and a faint blue glow from within while the orb charges.
  const material = useMemo(() => new THREE.MeshPhysicalMaterial({
    color: '#0B1120', roughness: 0.42, metalness: 0, clearcoat: 0.8, clearcoatRoughness: 0.2,
    sheen: 0.55, sheenColor: new THREE.Color('#5577E0'), sheenRoughness: 0.3, emissive: new THREE.Color('#1D3FAE'), emissiveIntensity: 0,
  }), []);
  useEffect(() => () => material.dispose(), [material]);
  const rig = useMemo(() => {
    const bone = (name: string) => scene.getObjectByName(name) as THREE.Bone;
    const rest = (b: THREE.Bone) => ({ p: b.position.clone(), q: b.quaternion.clone() });
    const P = (name: string) => bone(name).position.clone();
    // The palm's normal and the finger direction, from the rest pose.
    const F = P('middle-finger-tip').sub(P('middle-finger-phalanx-proximal')).normalize();
    const L = P('index-finger-phalanx-proximal').sub(P('pinky-finger-phalanx-proximal')).normalize();
    const N = new THREE.Vector3().crossVectors(L, F).normalize();
    const chain = (names: string[]): Chain => {
      const bones = names.map(bone), r = bones.map(rest);
      // Each segment flexes about the axis across it that turns it toward the palm.
      const axes = r.slice(0, -1).map((x, i) => new THREE.Vector3().crossVectors(r[i + 1].p.clone().sub(x.p).normalize(), N).normalize());
      return { bones, p: r.map(x => x.p), q: r.map(x => x.q), axes };
    };
    const fingers = FINGERS.map(f => chain(PARTS.map(p => `${f}-${p}`)));
    const thumb = chain(THUMB);
    // Where the orb is held: in front of the palm, a little up toward the fingers.
    const hold = P('middle-finger-phalanx-proximal').addScaledVector(F, 0.03).addScaledVector(N, 0.07);
    const wrist = P('wrist');
    scene.traverse(o => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh) { m.frustumCulled = false; m.material = material; }
    });
    return { fingers, thumb, N, hold, wrist };
  }, [scene, material]);

  const tmp = useMemo(() => ({ R: new THREE.Quaternion(), Q: new THREE.Quaternion(), v: new THREE.Vector3(), at: new THREE.Vector3() }), []);
  // Forward kinematics along one chain: joint i turns by flex[i] about its axis (plus spread at the knuckle), and every
  // joint after it is carried round. Bones are flat, so each gets its posed armature-space position and rotation.
  const solve = (c: Chain, flex: number[], first: number, spread = 0) => {
    const { R, Q, v, at } = tmp;
    R.identity(); at.copy(c.p[0]);
    c.bones.forEach((b, i) => {
      const k = i - first;
      if (k >= 0 && k < flex.length) {
        if (k === 0 && spread) R.multiply(Q.setFromAxisAngle(rig.N, -spread * DEG)); // positive spreads away from the middle finger
        R.multiply(Q.setFromAxisAngle(c.axes[i], flex[k] * DEG));
      }
      b.position.copy(at); b.quaternion.copy(R).multiply(c.q[i]);
      if (i < c.p.length - 1) at.add(v.copy(c.p[i + 1]).sub(c.p[i]).applyQuaternion(R));
    });
  };

  useFrame(() => {
    const { grip, open, glow } = pose.current;
    const blend = (pick: (p: typeof POSES.relaxed) => number) => mix(mix(pick(POSES.relaxed), pick(POSES.grip), grip), pick(POSES.open), open);
    rig.fingers.forEach((c, f) => solve(c, [0, 1, 2].map(j => blend(p => p.fingers[f][j])), 1, blend(p => p.spread[f])));
    solve(rig.thumb, [0, 1, 2].map(j => blend(p => p.thumb[j])), 0);
    material.emissiveIntensity = 0.08 * glow;
  });

  return (
    <group matrixAutoUpdate={false} matrix={BASIS.clone().scale(new THREE.Vector3(SCALE, SCALE, SCALE)).multiply(new THREE.Matrix4().makeTranslation(-rig.wrist.x, -rig.wrist.y, -rig.wrist.z))}>
      <primitive object={scene} />
      <object3D ref={anchor} position={rig.hold} />
    </group>
  );
}

useGLTF.preload(URL, false);
