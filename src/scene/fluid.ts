import { Camera, HalfFloatType, LinearFilter, Mesh, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial, WebGLRenderTarget, type IUniform, type Texture, type WebGLRenderer } from 'three';

// A small stable-fluids solver, run on the scene's own renderer before the post pass reads it (Effects.tsx). Its
// velocity bends the frame (the pointer's stir); its dye is the paint swooshed behind each chapter's heading, which the
// flow carries and which dries back as it fades. The fluid lies on the page: both fields shift with the scroll.
// Steps: curl, vorticity confinement, divergence, pressure (Jacobi), projection, advection. The screen edges are walls.
const SIM = 112, DYE = 384, PRESSURE_STEPS = 14;
const FORCE = 5000, RADIUS = 0.0018, CURL = 18;
const KEEP = 0.975, DYE_KEEP = 0.982; // kept per 60th of a second

const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }';
const FRAG = {
  splat: `uniform sampler2D uTarget; uniform float uAspect, uRadius; uniform vec3 uColor; uniform vec2 uPoint; varying vec2 vUv;
void main() { vec2 p = vUv - uPoint; p.x *= uAspect; gl_FragColor = vec4(texture2D(uTarget, vUv).xyz + exp(-dot(p, p) / uRadius) * uColor, 1.0); }`,
  advect: `uniform sampler2D uVelocity, uSource; uniform vec2 uTexel, uShift; uniform float uDt, uKeep; varying vec2 vUv;
void main() {
  vec2 from = vUv - uDt * texture2D(uVelocity, vUv).xy * uTexel - uShift;
  float inside = step(0.0, from.x) * step(from.x, 1.0) * step(0.0, from.y) * step(from.y, 1.0); // nothing comes in from off screen
  gl_FragColor = vec4(uKeep * inside * texture2D(uSource, from).xyz, 1.0);
}`,
  divergence: `uniform sampler2D uVelocity; uniform vec2 uTexel; varying vec2 vUv;
vec2 vel(vec2 uv) { vec2 s = vec2(1.0); if (uv.x < 0.0 || uv.x > 1.0) s.x = -1.0; if (uv.y < 0.0 || uv.y > 1.0) s.y = -1.0; return s * texture2D(uVelocity, clamp(uv, 0.0, 1.0)).xy; }
void main() {
  float d = 0.5 * (vel(vUv + vec2(uTexel.x, 0.0)).x - vel(vUv - vec2(uTexel.x, 0.0)).x + vel(vUv + vec2(0.0, uTexel.y)).y - vel(vUv - vec2(0.0, uTexel.y)).y);
  gl_FragColor = vec4(d, 0.0, 0.0, 1.0);
}`,
  curl: `uniform sampler2D uVelocity; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  float c = texture2D(uVelocity, vUv + vec2(uTexel.x, 0.0)).y - texture2D(uVelocity, vUv - vec2(uTexel.x, 0.0)).y
          - texture2D(uVelocity, vUv + vec2(0.0, uTexel.y)).x + texture2D(uVelocity, vUv - vec2(0.0, uTexel.y)).x;
  gl_FragColor = vec4(0.5 * c, 0.0, 0.0, 1.0);
}`,
  // Puts back the small swirls the coarse grid smooths away, so the stir curls instead of smearing.
  vorticity: `uniform sampler2D uVelocity, uCurl; uniform vec2 uTexel; uniform float uStrength, uDt; varying vec2 vUv;
void main() {
  float l = texture2D(uCurl, vUv - vec2(uTexel.x, 0.0)).x, r = texture2D(uCurl, vUv + vec2(uTexel.x, 0.0)).x;
  float b = texture2D(uCurl, vUv - vec2(0.0, uTexel.y)).x, t = texture2D(uCurl, vUv + vec2(0.0, uTexel.y)).x;
  vec2 f = 0.5 * vec2(abs(t) - abs(b), abs(r) - abs(l));
  f = f / (length(f) + 1e-4) * uStrength * texture2D(uCurl, vUv).x;
  f.y = -f.y;
  gl_FragColor = vec4(texture2D(uVelocity, vUv).xy + f * uDt, 0.0, 1.0);
}`,
  pressure: `uniform sampler2D uPressure, uDivergence; uniform vec2 uTexel; varying vec2 vUv;
float p(vec2 uv) { return texture2D(uPressure, clamp(uv, 0.0, 1.0)).x; }
void main() {
  float s = p(vUv - vec2(uTexel.x, 0.0)) + p(vUv + vec2(uTexel.x, 0.0)) + p(vUv - vec2(0.0, uTexel.y)) + p(vUv + vec2(0.0, uTexel.y));
  gl_FragColor = vec4(0.25 * (s - texture2D(uDivergence, vUv).x), 0.0, 0.0, 1.0);
}`,
  project: `uniform sampler2D uPressure, uVelocity; uniform vec2 uTexel; varying vec2 vUv;
float p(vec2 uv) { return texture2D(uPressure, clamp(uv, 0.0, 1.0)).x; }
void main() {
  vec2 g = vec2(p(vUv + vec2(uTexel.x, 0.0)) - p(vUv - vec2(uTexel.x, 0.0)), p(vUv + vec2(0.0, uTexel.y)) - p(vUv - vec2(0.0, uTexel.y)));
  gl_FragColor = vec4(texture2D(uVelocity, vUv).xy - g, 0.0, 1.0);
}`,
  scale: `uniform sampler2D uTexture; uniform float uValue; varying vec2 vUv; void main() { gl_FragColor = uValue * texture2D(uTexture, vUv); }`,
};

const material = (frag: string, uniforms: Record<string, IUniform>) =>
  new ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
const target = (w: number, h: number) =>
  new WebGLRenderTarget(w, h, { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
const pair = (w: number, h: number) => {
  const p = { read: target(w, h), write: target(w, h), swap() { [p.read, p.write] = [p.write, p.read]; } };
  return p;
};

export function createFluid(gl: WebGLRenderer) {
  const scene = new Scene(), camera = new Camera(); // the vertex shader draws in clip space, so no projection
  const quad = new Mesh(new PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  scene.add(quad);
  const u = (v: unknown = null): IUniform => ({ value: v });
  const m = {
    splat: material(FRAG.splat, { uTarget: u(), uAspect: u(1), uRadius: u(RADIUS), uColor: u([0, 0, 0]), uPoint: u([0, 0]) }),
    advect: material(FRAG.advect, { uVelocity: u(), uSource: u(), uTexel: u([0, 0]), uShift: u([0, 0]), uDt: u(0), uKeep: u(1) }),
    divergence: material(FRAG.divergence, { uVelocity: u(), uTexel: u([0, 0]) }),
    curl: material(FRAG.curl, { uVelocity: u(), uTexel: u([0, 0]) }),
    vorticity: material(FRAG.vorticity, { uVelocity: u(), uCurl: u(), uTexel: u([0, 0]), uStrength: u(CURL), uDt: u(0) }),
    pressure: material(FRAG.pressure, { uPressure: u(), uDivergence: u(), uTexel: u([0, 0]) }),
    project: material(FRAG.project, { uPressure: u(), uVelocity: u(), uTexel: u([0, 0]) }),
    scale: material(FRAG.scale, { uTexture: u(), uValue: u(0.8) }),
  };
  const pass = (mat: ShaderMaterial, to: WebGLRenderTarget) => { quad.material = mat; gl.setRenderTarget(to); gl.render(scene, camera); };

  let velocity = pair(1, 1), dye = pair(1, 1), pressure = pair(1, 1), divergence = target(1, 1), curl = target(1, 1), texel = [1, 1], aspect = 1;
  const all = () => [velocity.read, velocity.write, dye.read, dye.write, pressure.read, pressure.write, divergence, curl];
  const resize = (w: number, h: number) => {
    all().forEach(t => t.dispose());
    aspect = w / h;
    const size = (r: number) => (aspect >= 1 ? [Math.round(r * aspect), r] : [r, Math.round(r / aspect)]);
    const [sw, sh] = size(SIM), [dw, dh] = size(DYE);
    dye = pair(dw, dh);
    velocity = pair(sw, sh); pressure = pair(sw, sh); divergence = target(sw, sh); curl = target(sw, sh);
    texel = [1 / sw, 1 / sh];
    Object.values(m).forEach(mat => { if (mat.uniforms.uTexel) mat.uniforms.uTexel.value = texel; });
  };

  return {
    resize,
    texel: () => texel,
    texture: (): Texture => velocity.read.texture,
    dyeTexture: (): Texture => dye.read.texture,
    // A push at (x, y) in 0..1 screen space (y up), moving by (dx, dy) per frame; with ink > 0 it also lays down paint.
    splat(x: number, y: number, dx: number, dy: number, ink = 0, radius = RADIUS) {
      const s = m.splat.uniforms;
      s.uPoint.value = [x, y]; s.uAspect.value = aspect; s.uRadius.value = radius;
      const prev = gl.getRenderTarget();
      s.uTarget.value = velocity.read.texture; s.uColor.value = [dx * FORCE, dy * FORCE, 0];
      pass(m.splat, velocity.write); velocity.swap();
      if (ink > 0) { s.uTarget.value = dye.read.texture; s.uColor.value = [ink, 0, 0]; pass(m.splat, dye.write); dye.swap(); }
      gl.setRenderTarget(prev);
    },
    // shiftY: how far the page scrolled this frame, in screen heights (content moving up is positive).
    step(dt: number, shiftY = 0) {
      const prev = gl.getRenderTarget();
      m.curl.uniforms.uVelocity.value = velocity.read.texture; pass(m.curl, curl);
      const v = m.vorticity.uniforms;
      v.uVelocity.value = velocity.read.texture; v.uCurl.value = curl.texture; v.uDt.value = dt;
      pass(m.vorticity, velocity.write); velocity.swap();
      m.divergence.uniforms.uVelocity.value = velocity.read.texture; pass(m.divergence, divergence);
      m.scale.uniforms.uTexture.value = pressure.read.texture; pass(m.scale, pressure.write); pressure.swap();
      m.pressure.uniforms.uDivergence.value = divergence.texture;
      for (let i = 0; i < PRESSURE_STEPS; i++) { m.pressure.uniforms.uPressure.value = pressure.read.texture; pass(m.pressure, pressure.write); pressure.swap(); }
      m.project.uniforms.uPressure.value = pressure.read.texture; m.project.uniforms.uVelocity.value = velocity.read.texture;
      pass(m.project, velocity.write); velocity.swap();
      const a = m.advect.uniforms;
      a.uDt.value = dt; a.uShift.value = [0, shiftY];
      a.uVelocity.value = velocity.read.texture; a.uSource.value = velocity.read.texture; a.uKeep.value = KEEP ** (dt * 60);
      pass(m.advect, velocity.write); velocity.swap();
      a.uVelocity.value = velocity.read.texture; a.uSource.value = dye.read.texture; a.uKeep.value = DYE_KEEP ** (dt * 60);
      pass(m.advect, dye.write); dye.swap();
      gl.setRenderTarget(prev);
    },
    dispose() { all().forEach(t => t.dispose()); Object.values(m).forEach(mat => mat.dispose()); quad.geometry.dispose(); },
  };
}
