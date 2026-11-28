import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Latin subset only: the page is English. Fontsource maps "./*" to "./*.css", so no extension here.
import '@fontsource/big-shoulders-display/latin-900';
import '@fontsource-variable/hanken-grotesk';
import '@fontsource/martian-mono/latin-400';
import '@fontsource/martian-mono/latin-500';
import 'lenis/dist/lenis.css';
import './styles.css';
import App from './App';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
