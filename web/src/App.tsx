import { lazy, Suspense, useEffect, useState } from 'react';
import type { AuthMode, SignInResult } from './components/AuthPages.tsx';
import { MainPage } from './components/MainPage.tsx';
import { Toasts } from './components/Toasts.tsx';
import { getAccount, loadPrefs, matchesShortcut, savePrefs, setAccount, type Account } from './lib/prefs.ts';
import { startSync, stopSync } from './lib/sync.ts';
import { closeUserDb, openUserDb, requestPersistentStorage } from './lib/db.ts';
import { api } from './lib/api.ts';
import { useRoute, navigate, usePath, goPath, FOCUS_CAPTURE } from './lib/route.ts';
import { NotFound } from './components/NotFound.tsx';
import { captureSsoRequest, clearSsoRequest, ssoRequest, SSO_PATH } from './lib/sso.ts';
import { ENTER_PATH } from './lib/ssoEnter.ts';
import { SsoEnter } from './components/SsoEnter.tsx';

// Pages that are not the notes board load on demand (the service worker still keeps them for offline use).
const AuthPages = lazy(() => import('./components/AuthPages.tsx').then((m) => ({ default: m.AuthPages })));
const SettingsPage = lazy(() => import('./components/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })));
const SsoContinue = lazy(() => import('./components/SsoContinue.tsx').then((m) => ({ default: m.SsoContinue })));

captureSsoRequest();

const PUBLIC_PATHS: Record<string, AuthMode> = {
  '/login': 'login',
  '/register': 'register',
  '/check-email': 'check-email',
  '/forgot-password': 'forgot',
  '/verify-email': 'verify',
  '/reset-password': 'reset',
  '/privacy': 'privacy',
};
/** Addresses that are the app itself, besides the sign-in pages above. */
const KNOWN_PATHS = new Set(['/', '/index.html', SSO_PATH]);
// Pages that work the same whether or not someone is signed in on this device.
const ALWAYS_PUBLIC = new Set<AuthMode>(['verify', 'reset', 'privacy']);

export function App() {
  const [account, setAcc] = useState<Account | null>(getAccount);
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const path = usePath();
  const mode = PUBLIC_PATHS[path];

  // Open the signed-in account's own local database before showing its data.
  useEffect(() => {
    if (!account) return;
    let alive = true;
    openUserDb(account.id).then(
      () => alive && setReadyFor(account.id),
      () => {}, // closed again before it finished opening (signed out meanwhile)
    );
    return () => {
      alive = false;
    };
  }, [account?.id]);

  useEffect(() => {
    const lost = () => {
      // The queue stays in this account's database and is sent after the same account signs in again.
      stopSync();
      closeUserDb();
      setAccount(null);
      setAcc(null);
      setReadyFor(null);
    };
    window.addEventListener('note-me:auth-lost', lost);
    return () => window.removeEventListener('note-me:auth-lost', lost);
  }, []);

  function signedIn(res: SignInResult) {
    const next = { id: res.user.id, email: res.user.email, display_name: res.user.display_name };
    if (account && account.id !== next.id) {
      stopSync();
      closeUserDb();
      setReadyFor(null);
    }
    setAccount(next);
    setAcc(next);
    // Another app asked for this sign-in: go back to finish it.
    const sso = ssoRequest();
    goPath(sso ? SSO_PATH + sso : '/', true);
  }

  // From the linked app, whether or not someone is signed in here: it may be another account.
  if (path === ENTER_PATH) {
    return (
      <SsoEnter
        onDone={(res, next) => {
          clearSsoRequest();
          if (res) signedIn(res);
          else goPath('/', true);
          navigate(next);
        }}
      />
    );
  }

  const ssoNotice = path === SSO_PATH || !!ssoRequest();

  // An address this app doesn't have (the server answers every path with the app).
  if (!mode && !KNOWN_PATHS.has(path)) {
    return (
      <>
        <NotFound address={path + location.search} onHome={() => goPath('/', true)} />
        <Toasts />
      </>
    );
  }

  if (mode && (ALWAYS_PUBLIC.has(mode) || !account)) {
    return (
      <>
        <Suspense fallback={null}>
          <AuthPages mode={mode} onSignedIn={signedIn} />
        </Suspense>
        <Toasts />
      </>
    );
  }
  if (!account) {
    return (
      <>
        <Suspense fallback={null}>
          <AuthPages mode="login" onSignedIn={signedIn} ssoNotice={ssoNotice} />
        </Suspense>
        <Toasts />
      </>
    );
  }
  if (mode) {
    // Signed in but on a sign-in/sign-up address: go to the app.
    goPath('/', true);
    return null;
  }
  if (path === SSO_PATH) {
    return (
      <>
        <Suspense fallback={null}>
          <SsoContinue />
        </Suspense>
        <Toasts />
      </>
    );
  }
  if (readyFor !== account.id) return null;
  return <Shell key={account.id} />;
}

function Shell() {
  const route = useRoute();

  useEffect(() => {
    startSync();
    void requestPersistentStorage();
    // Refresh the account and preferences from the server when online; the local copy works offline.
    api<Account & { locale: 'th' | 'en'; settings: { capture_shortcut?: string } }>('GET', '/account/me')
      .then((me) => {
        setAccount(me);
        savePrefs({ locale: me.locale, ...(me.settings.capture_shortcut ? { captureShortcut: me.settings.capture_shortcut } : {}) });
      })
      .catch(() => {});
    return () => stopSync();
  }, []);

  // Global quick-capture shortcut, from any screen (FR-4.4).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, loadPrefs().captureShortcut)) return;
      e.preventDefault();
      if (route.name !== 'main' || route.noteId) navigate('/');
      window.setTimeout(() => window.dispatchEvent(new Event(FOCUS_CAPTURE)), 0);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route]);

  return (
    <>
      {route.name === 'settings' ? (
        <Suspense fallback={null}>
          <SettingsPage />
        </Suspense>
      ) : route.name === 'notfound' ? (
        <NotFound address={`#${route.path}`} onHome={() => navigate('/')} />
      ) : (
        <MainPage noteId={route.noteId} />
      )}
      <Toasts />
    </>
  );
}
