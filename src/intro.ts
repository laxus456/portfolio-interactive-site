// First visit: a loader covers the page until the 3D scene has drawn, then the hand intro plays once per session.
const KEY = 'jbm-intro';
export const introSeen = (() => { try { return sessionStorage.getItem(KEY) === '1'; } catch { return false; } })();
export const markIntroSeen = () => { try { sessionStorage.setItem(KEY, '1'); } catch { /* storage blocked */ } };

let startedAt = -1;
export const startIntro = () => { if (startedAt < 0) startedAt = performance.now(); };
// Seconds since the intro started; -1 while the loader is still up.
export const introElapsed = () => (startedAt < 0 ? -1 : (performance.now() - startedAt) / 1000);

let ready = false;
const subs = new Set<() => void>();
// has-scene: CSS may hand text to the 3D labels (landscape phones) only once the scene is actually drawing them.
export const setSceneReady = () => { if (!ready) { ready = true; document.documentElement.classList.add('has-scene'); subs.forEach(f => f()); } };
export const onSceneReady = (f: () => void) => { if (ready) f(); else subs.add(f); return () => { subs.delete(f); }; };
