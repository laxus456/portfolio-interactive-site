// Fontsource subpath imports ("@fontsource/x/900") are CSS files without an extension in the import path,
// so Vite's "*.css" declaration does not cover them. Declare them as side-effect-only modules.
declare module '@fontsource/*';
declare module '@fontsource-variable/*';
