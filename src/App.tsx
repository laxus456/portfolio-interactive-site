import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import Lenis from 'lenis';
import { person, nav, layers, upgrades, copy, contactLinks } from './content/site';
import { startTimeline, useTimeline, scrollToLayer, scrollToChapter, scrollToY, setLenis, tickScroll, lockScroll, prefersReducedMotion, finePointer, CHAPTER_TONES } from './scroll';
import { introSeen, startIntro, onSceneReady } from './intro';
import type { ContactIcon } from './content/site';

// Brand marks for the contact links (paths from the brands' published logos).
const ICONS: Record<ContactIcon, string> = {
  github: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
  linkedin: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
};

let scenePromise: ReturnType<typeof importScene> | null = null;
const importScene = () => import('./scene/Scene');
const loadScene = () => (scenePromise ??= importScene());
const Scene = lazy(loadScene);

// Smoothed, weighted wheel scrolling on desktop. Touch keeps the phone's own momentum; reduced motion keeps native scroll.
function useSmoothScroll() {
  useEffect(() => {
    if (!finePointer() || prefersReducedMotion()) return;
    const lenis = new Lenis({ lerp: 0.09, anchors: true });
    setLenis(lenis);
    let frame = 0;
    const raf = (t: number) => { tickScroll(t); frame = requestAnimationFrame(raf); }; // the 3D frame may step it first
    frame = requestAnimationFrame(raf);
    return () => { cancelAnimationFrame(frame); setLenis(null); lenis.destroy(); };
  }, []);
}

// The glass tiles lean toward the pointer (at most 14px) and settle back on springs whose x and y run at different
// rates, so the way back curves (the glass lens study's motion). Desktop mouse only; never under reduced motion.
function useGlassLean() {
  useEffect(() => {
    if (!finePointer() || prefersReducedMotion()) return;
    const tiles = [...document.querySelectorAll<HTMLElement>('.copy--glass')].map(el => ({ el, x: 0, y: 0, vx: 0, vy: 0 }));
    const ptr = { x: 0, y: 0, in: false };
    const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') { ptr.x = e.clientX; ptr.y = e.clientY; ptr.in = true; } };
    const out = (e: PointerEvent) => { if (!e.relatedTarget) ptr.in = false; };
    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerout', out);
    let raf = 0, last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.033, (now - last) / 1000); last = now;
      tiles.forEach(t => {
        let tx = 0, ty = 0;
        const live = ptr.in && !!t.el.closest('.is-in');
        if (!live && Math.abs(t.x) + Math.abs(t.y) + Math.abs(t.vx) + Math.abs(t.vy) < 0.02) return; // at rest
        if (live) {
          const r = t.el.getBoundingClientRect(); // includes the current lean: take it off to find the resting centre
          tx = (ptr.x - (r.left + r.width / 2 - t.x)) * 0.03; ty = (ptr.y - (r.top + r.height / 2 - t.y)) * 0.03;
          const m = Math.hypot(tx, ty); if (m > 14) { tx *= 14 / m; ty *= 14 / m; }
        }
        for (let i = 0, h = dt / 2; i < 2; i++) {
          t.vx += (-170 * (t.x - tx) - 14 * t.vx) * h; t.x += t.vx * h;
          t.vy += (-115 * (t.y - ty) - 11.5 * t.vy) * h; t.y += t.vy * h;
        }
        t.el.style.setProperty('--lean-x', `${t.x.toFixed(2)}px`); t.el.style.setProperty('--lean-y', `${t.y.toFixed(2)}px`);
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('pointermove', move); document.removeEventListener('pointerout', out); };
  }, []);
}

const hasWebGL = () => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } };

// The nav steps out of the way while reading down and comes back as soon as the visitor scrolls up.
function useNavHidden() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (y > 160 && y > last + 6) setHidden(true);
      else if (y < last - 6 || y <= 160) setHidden(false);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return hidden;
}

// A chapter is a tall section whose content stays pinned while scroll plays its 3D moment.
// glass: the copy sits on a thick liquid-glass tile (the WebGL pass refracts the scene under it; see Effects.tsx).
// height: in svh, counted against --svh (scroll.ts holds it steady while the phone keyboard is up).
function Chapter({ id, index, height, variant, label, children, aside, glass }: { id: string; index: number; height: number; variant?: string; label: string; children: ReactNode; aside?: ReactNode; glass?: boolean }) {
  const tl = useTimeline();
  const [mounted, setMounted] = useState(false);
  useEffect(() => { const f = requestAnimationFrame(() => setMounted(true)); return () => cancelAnimationFrame(f); }, []);
  const isIn = mounted && tl.inView[index];
  return (
    <section id={id} className={`chapter${variant ? ` chapter--${variant}` : ''}${isIn ? ' is-in' : ''}`} style={{ '--h': `calc(${height} * var(--svh))` } as CSSProperties} aria-labelledby={label}>
      <div className="pin"><div className={`copy${glass ? ' copy--glass' : ''}`}>{children}</div>{aside}</div>
    </section>
  );
}

// Contact form: posts to the Vercel Function in api/contact.ts, which emails Jan. No address is ever shown on the page.
type FormState = 'idle' | 'sending' | 'sent' | 'error';
const SEND_FAILED = 'The message could not be sent. Please try again later.';
function ContactForm() {
  const [state, setState] = useState<FormState>('idle');
  const [error, setError] = useState('');
  const [openedAt] = useState(() => Date.now());
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setState('sending'); setError('');
    try {
      const res = await fetch('/api/contact', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), elapsed: Date.now() - openedAt }),
      });
      if (!res.ok) {
        const body: { error?: unknown } = await res.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : SEND_FAILED);
      }
      form.reset(); setState('sent');
    } catch (err) {
      setState('error'); setError(err instanceof Error && !(err instanceof TypeError) ? err.message : SEND_FAILED);
    }
  }
  return (
    <form className="contact-card" onSubmit={onSubmit} aria-labelledby="form-h">
      <h3 id="form-h" className="contact-card__title">Send a message</h3>
      <label className="field"><span>Name</span><input name="name" autoComplete="name" required maxLength={80} /></label>
      <label className="field"><span>Email</span><input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
      <label className="field"><span>Message</span><textarea name="message" rows={4} required minLength={10} maxLength={2000} /></label>
      <div className="hp" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
      <div className="contact-card__foot">
        <button className="btn btn--primary" type="submit" disabled={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Send message'}</button>
        <p className={`form-status form-status--${state}`} role="status">{state === 'sent' ? 'Sent. Thank you.' : state === 'error' ? error : ''}</p>
      </div>
    </form>
  );
}

const railLabels = ['Intro', ...nav.map(n => n.label), 'Contact'];

// The loader's centrepiece: ReactDrops' liquid glass logo (src/loader, ReactDrops Component License 1.0). A drop of
// glass forms over the JBM sign, then a second drop opens into the full name. Its own chunk, fetched only on a first visit.
const LiquidGlassLogo = lazy(() => import('./loader/liquid-glass-logo').then(m => ({ default: m.LiquidGlassLogo })));
const REVEAL_SPEED = 1.3, REVEAL_MS = 3300 / REVEAL_SPEED; // its scripted sequence is 3.3s at speed 1

// First visit only: the glass reveal of the name plays while the 3D chunk downloads, with one line of argon light
// filling below it; then the panel lifts and hands over to the intro. The 3D scene itself (its WebGL context, shader
// compiles and first frames) mounts only once the reveal has finished and the name holds still (onRevealed): run together
// they fought over the GPU and the reveal stuttered. The panel waits for the reveal and the scene,
// never past 9 seconds, and any tap, key, wheel or touch skips it at once (user control).
function Loader({ onDone, onRevealed }: { onDone: () => void; onRevealed: () => void }) {
  const bar = useRef<HTMLSpanElement>(null), root = useRef<HTMLDivElement>(null), finishedAt = useRef(0);
  const [leaving, setLeaving] = useState(false);
  // Sized once for the screen it opens on: the name stays on one line from a 320px phone up.
  const [fontSize] = useState(() => Math.round(Math.min(72, Math.max(24, window.innerWidth * 0.07))));
  useEffect(() => {
    history.scrollRestoration = 'manual'; window.scrollTo(0, 0); lockScroll(true);
    let target = 0.12, shown = 0, raf = 0, exit = 0, done = false, revealAt = 0, last = performance.now(), told = false;
    finishedAt.current = 0;
    let skipped = false;
    const skip = () => { skipped = true; };
    const skipOn = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    skipOn.forEach(e => window.addEventListener(e, skip, { passive: true }));
    const t0 = last, bump = (v: number) => { target = Math.max(target, v); };
    const still = prefersReducedMotion();
    document.fonts?.ready.then(() => bump(0.35));
    loadScene().then(() => bump(0.7), () => bump(1));
    const off = onSceneReady(() => bump(1));
    const tick = (now: number) => {
      // Eased per second, not per frame: a device drawing a few frames a second still fills the line on time.
      const cap = now - t0 > 9000, k = 1 - Math.exp(-(now - last) / 1000 * 4.2); last = now;
      // The line moves with the reveal (it never parks while the name forms), then fills as the scene draws.
      if (revealAt) bump(0.15 + 0.6 * Math.min(1, (now - revealAt) / REVEAL_MS));
      if (cap || skipped) { bump(1); shown = 1; }
      else shown = target === 1 && shown > 0.995 ? 1 : shown + (target - shown) * k;
      if (bar.current) bar.current.style.transform = `scaleX(${shown})`;
      if (!revealAt && root.current?.querySelector('[data-liquid-glass-ready]')) revealAt = now;
      // The reveal is over when it says so (onFinish), whatever the frame rate. One that cannot run (no WebGL2: the
      // component shows its still fallback) or never started is not waited for.
      const fallback = !!root.current?.querySelector('.liquid-glass-logo-fallback');
      const revealed = still || fallback || skipped || finishedAt.current > 0 || (!revealAt && now - t0 > 4000);
      if ((revealed || cap) && !told) { told = true; onRevealed(); }
      // A beat on the finished name before the panel lifts, even when the scene is already waiting.
      const read = !finishedAt.current || now - finishedAt.current > 450;
      if (skipped || (shown === 1 && now - t0 > 1100 && ((revealed && read) || cap))) {
        done = true; setLeaving(true); lockScroll(false); startIntro();
        exit = window.setTimeout(onDone, 1000);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); clearTimeout(exit); off(); skipOn.forEach(e => window.removeEventListener(e, skip)); if (!done) lockScroll(false); };
  }, [onDone, onRevealed]);
  return (
    <div className={`loader${leaving ? ' is-leaving' : ''}`} ref={root} role="status" aria-label="Loading">
      <div className="loader__logo">
        <Suspense fallback={null}>
          <LiquidGlassLogo logo="/jbm.svg" mark="logo" text={person.name.toUpperCase()} ending="wordmark" aria-label={person.name}
            fontFamily={'"Big Shoulders Display", "Arial Narrow", sans-serif'} fontWeight={900} fontStretch="normal" fontSize={fontSize}
            letterSpacing={0.005} markGap={0.3} logoColor="#F1ECE4" textColor="#F1ECE4" tileColor="#0A1022" background="#0D0E12" maxDpr={1.25} decay={0.7} speed={REVEAL_SPEED}
            onFinish={() => { finishedAt.current = performance.now(); }} />
        </Suspense>
      </div>
      <span className="loader__bar" aria-hidden="true"><span ref={bar} /></span>
    </div>
  );
}

const Arrow = () => (
  <svg className="stat__arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M4 12h15m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default function App() {
  const tl = useTimeline();
  const navHidden = useNavHidden();
  const [showScene, setShowScene] = useState(false);
  const [loading, setLoading] = useState(() => !introSeen && hasWebGL());
  const finishLoading = useCallback(() => setLoading(false), []);
  const mountScene = useCallback(() => setShowScene(true), []);
  useSmoothScroll();
  useGlassLean();
  useEffect(() => startTimeline(), []);
  useEffect(() => {
    if (!hasWebGL()) return;
    if (loading) return; // the loader mounts the scene itself, once its reveal has played (mountScene)
    // Text paints first; the 3D chunk loads once the browser is idle (Doherty threshold).
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 200));
    idle(() => setShowScene(true));
  }, []);
  const [first, ...rest] = person.name.split(' ');

  return (
    <>
      <nav className={`nav${navHidden ? ' nav--hidden' : ''}`} aria-label="Main">
        <a className="nav__mark" href="#top" aria-label={person.name}>JBM</a>
        <ul className="nav__links">{nav.map(n => <li key={n.href}><a href={n.href}>{n.label}</a></li>)}</ul>
        <a className="btn btn--primary" href="#contact">Get in touch</a>
      </nav>
      {loading && <Loader onDone={finishLoading} onRevealed={mountScene} />}
      {showScene && <Suspense fallback={null}><Scene /></Suspense>}
      <nav className={`rail${tl.pastHero ? ' is-on' : ''}`} aria-label="Chapters">
        <ol>{railLabels.map((l, i) => (
          <li key={l}>
            <button type="button" aria-current={tl.chapter === i ? 'step' : undefined} onClick={() => scrollToChapter(i)}>
              <span className="rail__label">{l}</span><span className="rail__n">0{i + 1}</span>
            </button>
          </li>
        ))}</ol>
      </nav>
      <button type="button" className={`to-top${tl.pastHero ? ' is-on' : ''}${tl.chapter === 5 ? ' at-end' : ''}`} onClick={() => scrollToY(0)} aria-label="Back to top">
        <svg className="to-top__ring" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22.5" /></svg>
        <svg className="to-top__arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
      </button>
      <main className={tl.chapter === 0 || tl.chapter === 5 ? 'shade-light' : undefined} style={{ '--tone': CHAPTER_TONES[tl.tone] } as CSSProperties}>{/* glass-tile chapters need little shade */}
        <Chapter id="top" index={0} height={200} variant="hero" label="top-h" glass>
          <h1 id="top-h">{first} {rest.slice(0, -1).join(' ')}<br />{rest.at(-1)}</h1>
          <p className="lead">{person.role}</p>
          <div className="actions">
            <a className="btn btn--primary" href="#contact">Get in touch</a>
            <a className="btn btn--ghost" href="#skills">See the stack</a>
          </div>
          <p className="scroll-cue" aria-hidden="true"><span />Scroll</p>
        </Chapter>

        <Chapter id="skills" index={1} height={340} label="skills-h">
          <h2 id="skills-h">{copy.skills.title}</h2>
          <p className="lead">{copy.skills.body}</p>
          <ul className="layers">
            {layers.map((l, i) => (
              <li key={l.name} style={{ '--i': i } as CSSProperties}>
                <button type="button" className="layer" aria-pressed={tl.layer === i} onClick={() => scrollToLayer(i)}>
                  <span className="layer__name">{l.name}</span>
                  <span className="layer__tech">{l.tech.join(' · ')}</span>
                  <span className="layer__job">{l.job}</span>
                </button>
              </li>
            ))}
          </ul>
        </Chapter>

        <Chapter id="request" index={2} height={320} variant="wipe" label="request-h">
          <h2 id="request-h">{copy.request.title}</h2>
          <p className="lead">{copy.request.body}</p>
          <ol className="sr-only" aria-label="Services the request passes through">{copy.request.steps.map(st => <li key={st}>{st}</li>)}</ol>
        </Chapter>

        <Chapter id="upgrades" index={3} height={280} variant="long" label="upgrades-h">
          <h2 id="upgrades-h">{copy.upgrades.title}</h2>
          <p className="lead">{copy.upgrades.body}</p>
          <ul className={`stats${tl.seated ? ' is-seated' : ''}`}>
            {upgrades.map((u, i) => (
              <li key={u.label} style={{ '--i': i } as CSSProperties}>
                <div className="stat__nums">
                  <span className="stat__from">{u.from}</span><Arrow />
                  <span className="stat__to"><span>{u.to}</span></span>
                </div>
                <div className="stat__label">{u.label}</div>
              </li>
            ))}
          </ul>
        </Chapter>

        <Chapter id="agents" index={4} height={280} variant="neon" label="agents-h">
          <h2 id="agents-h">{copy.agents.lead} <span className="accent">{copy.agents.title}</span></h2>
          <p className="lead">{copy.agents.body}</p>
        </Chapter>

        <Chapter id="contact" index={5} height={240} variant="contact" label="contact-h" glass
          aside={<><ContactForm /><p className="colophon">© 2026 {person.name}{/* phones: the floating back-to-top steps away here so it never covers the form */}<button type="button" className="colophon__top" onClick={() => scrollToY(0)}>Back to top</button></p></>}>
          <h2 id="contact-h">{copy.contact.title}</h2>
          <p className="lead">{copy.contact.body}</p>
          <ul className="contact__links">{contactLinks.map(c => (
            <li key={c.label}>
              <a className="icon-link" href={c.href} target="_blank" rel="noreferrer">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[c.icon]} fill="currentColor" /></svg>
                <span>{c.label}</span>
              </a>
            </li>
          ))}</ul>
        </Chapter>
      </main>
    </>
  );
}
