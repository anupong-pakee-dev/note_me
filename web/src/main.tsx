import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Bundled fonts (Thai + Latin only) so the app looks the same offline.
import '@fontsource/ibm-plex-sans-thai/thai-400.css';
import '@fontsource/ibm-plex-sans-thai/latin-400.css';
import '@fontsource/ibm-plex-sans-thai/thai-500.css';
import '@fontsource/ibm-plex-sans-thai/latin-500.css';
import '@fontsource/ibm-plex-sans-thai/thai-600.css';
import '@fontsource/ibm-plex-sans-thai/latin-600.css';
import '@fontsource/ibm-plex-sans-thai/thai-700.css';
import '@fontsource/ibm-plex-sans-thai/latin-700.css';
import { i18nReady } from './lib/i18n.ts';
import { startTheme } from './lib/theme.ts';
import './styles.css';
import { App } from './App.tsx';
import { CrashGuard } from './components/CrashGuard.tsx';
import { ConnectionToasts } from './components/Toasts.tsx';

startTheme();
await i18nReady;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashGuard>
      <App />
    </CrashGuard>
    <ConnectionToasts />
  </StrictMode>,
);
