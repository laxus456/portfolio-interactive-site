import { useSyncExternalStore } from 'react';
import type Lenis from 'lenis';

// Chapters are tall sections whose content stays pinned (CSS sticky) while scroll scrubs their animation.
export const CHAPTERS = ['top', 'skills', 'request', 'upgrades', 'agents', 'contact'] as const;
export const LAYER_COUNT = 6;

// Scroll speed, smoothed: 0 at rest, toward 1 on a fast flick. The scene uses it for a brief light boost (exaggeration).
let speed = 0;
export const scrollSpeed = () => speed;
export const setScrollSpeed = (v: number) => { speed = v; };

interface Box { top: number; height: number }
let boxes: Box[] = [];
let vh = typeof window === 'undefined' ? 900 : window.innerHeight;
let lenis: Lenis | null = null;

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const smooth = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const setLenis = (l: Lenis | null) => { lenis = l; if (l && locked) l.stop(); };
// Held while the loader covers the page, so the intro always starts at the top.
let locked = false;
export function lockScroll(on: boolean) {
  locked = on;
  document.documentElement.classList.toggle('is-locked', on);
  if (lenis) { if (on) lenis.stop(); else lenis.start(); }
}
export const viewportHeight = () => vh;
export const smoothScrolling = () => lenis !== null;
// Lenis is stepped once per frame by whichever loop gets there first (App's own, or the 3D frame before the glass panels
// read the DOM), so the page has scrolled for this frame before the canvas draws glass over it.
let lastTick = -1;
export function tickScroll(t: number) {
  if (!lenis || t <= lastTick) return;
  lastTick = t;
  lenis.raf(t);
}

// Chapter lengths are counted in --svh (see styles.css). Some phone browsers shrink the viewport for the on-screen keyboard,
// and svh with it: the whole page would shrink under the reader and the scroll position would land in an earlier chapter.
// So while a form field has focus, the last measure holds. A rotation (width change) always re-measures.
let lastWidth = 0;
let probe: HTMLDivElement | null = null;
const typing = () => document.activeElement?.matches('input, textarea, select') ?? false;
function measure() {
  if (typing() && window.innerWidth === lastWidth) return;
  lastWidth = window.innerWidth;
  if (!probe) {
    probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:100svh;visibility:hidden;pointer-events:none';
    document.body.appendChild(probe);
  }
  const svh = probe.getBoundingClientRect().height / 100 || window.innerHeight / 100; // no svh support: plain viewport
  document.documentElement.style.setProperty('--svh', `${svh}px`);
  vh = window.innerHeight;
  boxes = CHAPTERS.map(id => {
    const el = document.getElementById(id);
    if (!el) return { top: 0, height: vh };
    const r = el.getBoundingClientRect();
    return { top: r.top + window.scrollY, height: r.height };
  });
}

// 0 when a chapter pins, 1 when it lets go.
export function progress(i: number, y = window.scrollY) {
  const b = boxes[i]; if (!b) return 0;
  return clamp01((y - b.top) / Math.max(1, b.height - vh));
}

// Where the story is: chapter i at progress p, or in the one-screen hand-over to chapter i + 1 (gap 0..1).
export function story(y = window.scrollY): { i: number; p: number; gap: number } {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i];
    if (y < b.top) continue;
    const pinEnd = b.top + b.height - vh;
    if (y <= pinEnd || i === boxes.length - 1) return { i, p: progress(i, y), gap: 0 };
    return { i, p: 1, gap: clamp01((y - pinEnd) / vh) };
  }
  return { i: 0, p: 0, gap: 0 };
}

// What the HTML needs to know: the active skills layer, which chapters are on screen, whether the upgrade has seated.
interface Snapshot { layer: number; inView: boolean[]; seated: boolean; chapter: number; pastHero: boolean }
let snap: Snapshot = { layer: 0, inView: CHAPTERS.map((_, i) => i === 0), seated: false, chapter: 0, pastHero: false };
const subs = new Set<() => void>();

function update() {
  const y = window.scrollY;
  const layer = Math.round(Math.min(LAYER_COUNT - 1, Math.max(0, progress(1, y) * LAYER_COUNT - 0.5)));
  const inView = boxes.map(b => y + vh * 0.55 >= b.top && y < b.top + b.height - vh * 0.35);
  const seated = progress(3, y) > 0.72;
  const s = story(y), chapter = s.gap > 0.5 ? s.i + 1 : s.i, pastHero = y > vh;
  if (layer !== snap.layer || seated !== snap.seated || chapter !== snap.chapter || pastHero !== snap.pastHero || inView.some((v, i) => v !== snap.inView[i])) {
    snap = { layer, inView, seated, chapter, pastHero };
    subs.forEach(f => f());
  }
}

export function startTimeline() {
  let frame = 0;
  const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
  const onResize = () => { measure(); update(); };
  onResize();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize);
  const ro = new ResizeObserver(onResize); ro.observe(document.body);
  document.fonts?.ready.then(onResize);
  return () => { cancelAnimationFrame(frame); window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize); ro.disconnect(); };
}

export const useTimeline = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => snap);

export function scrollToY(y: number) {
  if (lenis) lenis.scrollTo(y, { duration: 1.2 });
  else window.scrollTo({ top: y, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
export function scrollToChapter(i: number) {
  const b = boxes[i]; if (!b) return;
  scrollToY(i === 0 ? 0 : b.top + 2);
}
export function scrollToLayer(i: number) {
  const b = boxes[1]; if (!b) return;
  scrollToY(b.top + ((i + 0.5) / LAYER_COUNT) * Math.max(1, b.height - vh));
}

// Phones and tablets held upright stack the copy over the 3D. A phone on its side is too short for that, so it keeps the
// desktop composition (copy left, subject right), compacted. Keep in sync with the media queries in styles.css.
export const stackedLayout = (w: number, h: number) => w < 1024 && !(w > h && h <= 540);

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const finePointer = () => window.matchMedia('(pointer: fine)').matches;
