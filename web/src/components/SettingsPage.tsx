import { useEffect, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { api, ApiError, NetworkError } from '../lib/api.ts';
import { db } from '../lib/db.ts';
import { clearLocalData } from '../lib/repo.ts';
import { DEFAULT_SHORTCUT, getAccount, loadPrefs, savePrefs, setAccount, shortcutFromEvent } from '../lib/prefs.ts';
import { resetSyncCursor, stopSync, syncNow } from '../lib/sync.ts';
import { formatDateTime } from '../lib/dates.ts';
import { showToast } from '../lib/toast.ts';
import { navigate } from '../lib/route.ts';
import { LanguageSwitch } from './LanguageSwitch.tsx';

function useErrorText() {
  const { t } = useTranslation();
  return (err: unknown) =>
    err instanceof NetworkError ? t('errors.network') : err instanceof ApiError ? t(`errors.${err.code}`, { defaultValue: err.message || t('errors.generic') }) : t('errors.generic');
}

export function SettingsPage() {
  const { t } = useTranslation();
  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner settings-head">
          <button type="button" className="icon-btn" onClick={() => navigate('/')} aria-label={t('settings.back')}>
            ←
          </button>
          <h1>{t('settings.title')}</h1>
        </div>
      </header>
      <main className="content settings">
        <AccountSection />
        <section>
          <h2>{t('settings.language')}</h2>
          <LanguageSwitch />
        </section>
        <ShortcutSection />
        <PasswordSection />
        <DevicesSection />
        <DataSection />
        <StorageSection />
        <LogoutSection />
        <DeleteAccountSection />
        <p className="small">
          <a className="link" href="/privacy" target="_blank" rel="noopener">{t('settings.legal')}</a>
        </p>
      </main>
    </div>
  );
}

function ShortcutSection() {
  const { t } = useTranslation();
  const [value, setValue] = useState(loadPrefs().captureShortcut);

  function save(shortcut: string) {
    setValue(shortcut);
    savePrefs({ captureShortcut: shortcut });
    void api('PATCH', '/account/settings', { settings: { capture_shortcut: shortcut } }).catch(() => {});
  }

  return (
    <section>
      <h2>{t('settings.shortcut')}</h2>
      <div className="row">
        <input
          className="shortcut"
          readOnly
          value={value}
          aria-label={t('settings.shortcut')}
          title={t('settings.shortcutHint')}
          onKeyDown={(e) => {
            if (e.key === 'Tab') return;
            e.preventDefault();
            const s = shortcutFromEvent(e);
            // Require a modifier so typing in the app never triggers it by accident.
            if (s && (e.altKey || e.ctrlKey || e.metaKey)) save(s);
          }}
        />
        <button type="button" className="btn" onClick={() => save(DEFAULT_SHORTCUT)}>
          {t('settings.shortcutReset')}
        </button>
      </div>
      <p className="muted small">{t('settings.shortcutHint')}</p>
    </section>
  );
}

function PasswordSection() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== again) return setMsg({ ok: false, text: t('settings.passwordMismatch') });
    try {
      await api('POST', '/account/change-password', { current_password: cur, new_password: next });
      setCur('');
      setNext('');
      setAgain('');
      setMsg({ ok: true, text: t('settings.passwordChanged') });
    } catch (err) {
      setMsg({ ok: false, text: errText(err) });
    }
  }

  return (
    <section>
      <h2>{t('settings.password')}</h2>
      <form className="stack" onSubmit={submit}>
        <input type="email" autoComplete="username" value={getAccount()?.email ?? ''} readOnly hidden />
        <label className="field">
          <span>{t('settings.currentPassword')}</span>
          <input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />
        </label>
        <label className="field">
          <span>{t('settings.newPassword')}</span>
          <input type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required />
        </label>
        <label className="field">
          <span>{t('settings.confirmPassword')}</span>
          <input type="password" autoComplete="new-password" minLength={10} value={again} onChange={(e) => setAgain(e.target.value)} required />
        </label>
        {msg && (
          <p className={msg.ok ? 'ok' : 'error'} role="alert">
            {msg.text}
          </p>
        )}
        <div>
          <button className="btn primary" type="submit">
            {t('settings.changePassword')}
          </button>
        </div>
      </form>
    </section>
  );
}

interface SessionRow {
  id: string;
  device_label: string;
  last_used_at: string;
  current: boolean;
}

function DevicesSection() {
  const { t, i18n } = useTranslation();
  const errText = useErrorText();
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api<{ sessions: SessionRow[] }>('GET', '/account/sessions')
      .then((r) => {
        setSessions(r.sessions);
        setError(null);
      })
      .catch((e) => setError(errText(e)));
  useEffect(() => void load(), []);

  return (
    <section>
      <h2>{t('settings.devices')}</h2>
      {error && <p className="muted">{error}</p>}
      <ul className="list">
        {sessions?.map((s) => (
          <li key={s.id}>
            <div>
              <strong>{s.device_label}</strong> {s.current && <span className="tag">{t('settings.thisDevice')}</span>}
              <div className="muted small">{t('settings.lastUsed', { date: formatDateTime(s.last_used_at, i18n.language) })}</div>
            </div>
            {!s.current && (
              <button type="button" className="btn small" onClick={() => void api('DELETE', `/account/sessions/${s.id}`).then(load).catch((e) => setError(errText(e)))}>
                {t('settings.signOutDevice')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {sessions && sessions.length > 1 && (
        <button type="button" className="btn" onClick={() => void api('DELETE', '/account/sessions').then(load).catch((e) => setError(errText(e)))}>
          {t('settings.signOutOthers')}
        </button>
      )}
    </section>
  );
}

function DataSection() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function onFile(file: File) {
    setMsg(null);
    try {
      const json = JSON.parse(await file.text());
      const r = await api<{ notes_added: number; notes_skipped: number }>('POST', '/data/import', json);
      setMsg({ ok: true, text: t('settings.importResult', { added: r.notes_added, skipped: r.notes_skipped }) });
      void syncNow();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof SyntaxError ? t('errors.IMPORT_INVALID') : errText(err) });
    }
  }

  return (
    <section>
      <h2>{t('settings.data')}</h2>
      <div className="row wrap">
        <a className="btn" href="/api/v1/data/export?format=json" download>
          {t('settings.exportJson')}
        </a>
        <a className="btn" href="/api/v1/data/export?format=markdown" download>
          {t('settings.exportMarkdown')}
        </a>
      </div>
      <label className="file-btn btn">
        {t('settings.import')}
        <input
          type="file"
          accept="application/json,.json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
            e.target.value = '';
          }}
        />
      </label>
      <p className="muted small">{t('settings.importHint')}</p>
      {msg && (
        <p className={msg.ok ? 'ok' : 'error'} role="status">
          {msg.text}
        </p>
      )}
    </section>
  );
}

function StorageSection() {
  const { t } = useTranslation();
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted).catch(() => setPersisted(false));
  }, []);
  return (
    <section>
      <h2>{t('settings.storage')}</h2>
      {persisted !== null && <p className="muted small">{persisted ? t('settings.storagePersisted') : t('settings.storageNotPersisted')}</p>}
      <button
        type="button"
        className="btn"
        onClick={async () => {
          await resetSyncCursor();
          await syncNow();
          showToast(t('settings.saved'), { kind: 'success' });
        }}
      >
        {t('settings.resync')}
      </button>
    </section>
  );
}

function LogoutSection() {
  const { t } = useTranslation();
  const [clear, setClear] = useState(false);
  const pending = useLiveQuery(() => db.outbox.count(), [], 0);

  async function logout() {
    if (!clear) await syncNow();
    try {
      await api('POST', '/auth/logout');
    } catch {
      // Offline: the server session expires on its own or can be revoked from another device.
    }
    stopSync();
    if (clear) await clearLocalData();
    window.dispatchEvent(new Event('note-me:auth-lost'));
    navigate('/');
  }

  return (
    <section>
      <h2>{t('settings.logout')}</h2>
      <label className="check">
        <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />
        {t('settings.clearLocal')}
      </label>
      {clear && pending > 0 && (
        <p className="warn" role="alert">
          ⚠ {t('settings.unsyncedWarning', { count: pending })}
        </p>
      )}
      <button type="button" className="btn danger" onClick={() => void logout()}>
        {t('settings.logout')}
      </button>
    </section>
  );
}

function AccountSection() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const account = getAccount();
  const [name, setName] = useState(account?.display_name ?? '');
  const [newEmail, setNewEmail] = useState('');
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function saveName() {
    try {
      const me = await api('PATCH', '/account/profile', { display_name: name });
      setAccount(me);
      setMsg({ ok: true, text: t('settings.saved') });
    } catch (err) {
      setMsg({ ok: false, text: errText(err) });
    }
  }

  async function changeEmail(e: FormEvent) {
    e.preventDefault();
    try {
      await api('POST', '/account/change-email', { new_email: newEmail, password: pw });
      setNewEmail('');
      setPw('');
      setMsg({ ok: true, text: t('settings.changeEmailSent') });
    } catch (err) {
      setMsg({ ok: false, text: errText(err) });
    }
  }

  return (
    <section>
      <h2>{t('settings.account')}</h2>
      <p>
        {t('settings.email')}: <strong>{account?.email}</strong>
      </p>
      <div className="row">
        <label className="field">
          <span>{t('settings.displayName')}</span>
          <input type="text" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button type="button" className="btn" onClick={() => void saveName()}>
          {t('settings.saveName')}
        </button>
      </div>
      <form className="stack" onSubmit={changeEmail}>
        <h3>{t('settings.changeEmail')}</h3>
        <label className="field">
          <span>{t('settings.newEmail')}</span>
          <input type="email" autoComplete="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} required />
        </label>
        <label className="field">
          <span>{t('settings.passwordToConfirm')}</span>
          <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
        </label>
        <div>
          <button className="btn" type="submit">
            {t('settings.changeEmail')}
          </button>
        </div>
      </form>
      {msg && (
        <p className={msg.ok ? 'ok' : 'error'} role="status">
          {msg.text}
        </p>
      )}
    </section>
  );
}

function DeleteAccountSection() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function remove(e: FormEvent) {
    e.preventDefault();
    try {
      await api('DELETE', '/account', { password: pw });
      stopSync();
      await clearLocalData();
      showToast(t('settings.deleted'), { kind: 'success' });
      window.dispatchEvent(new Event('note-me:auth-lost'));
      navigate('/');
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <section className="danger-zone">
      <h2>{t('settings.deleteAccount')}</h2>
      <p className="warn">{t('settings.deleteWarning')}</p>
      <form className="stack" onSubmit={remove}>
        <label className="field">
          <span>{t('settings.deleteConfirm')}</span>
          <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div>
          <button className="btn danger" type="submit" disabled={!pw}>
            {t('settings.deleteButton')}
          </button>
        </div>
      </form>
    </section>
  );
}
