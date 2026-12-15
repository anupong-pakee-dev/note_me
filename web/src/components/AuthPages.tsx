import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { api, ApiError, NetworkError } from '../lib/api.ts';
import { DEFAULT_SHORTCUT, savePrefs, type Account } from '../lib/prefs.ts';
import { goPath } from '../lib/route.ts';
import { LanguageSwitch } from './LanguageSwitch.tsx';

// Public screens (section 7): sign in, sign up, check your e-mail, confirm
// e-mail, forgot password, set a new password, terms/privacy.
// Links in e-mails carry the token after "#", so it never reaches server logs
// or other sites; the page sends it with POST only when the person presses
// the button, so mail scanners that open links do not use it up.

export type AuthMode = 'login' | 'register' | 'check-email' | 'verify' | 'forgot' | 'reset' | 'privacy';

export interface SignInResult {
  user: Account & { locale: 'th' | 'en'; settings: { capture_shortcut?: string } };
}

interface AuthConfig {
  registration: 'open' | 'invite' | 'closed';
  captcha_site_key: string | null;
}

const PASSWORD_MIN = 10;
const tokenFromHash = () => new URLSearchParams(location.hash.slice(1)).get('token') ?? '';

function useErrorText() {
  const { t } = useTranslation();
  return (err: unknown): string => {
    if (err instanceof NetworkError) return t('login.offline');
    if (err instanceof ApiError) {
      if (err.code === 'AUTH_RATE_LIMITED') return t('errors.AUTH_RATE_LIMITED', { seconds: err.data.retry_after ?? 60 });
      const problem = err.fields.password ?? err.fields.new_password;
      if (err.code === 'PASSWORD_WEAK' && problem) return t(`passwordProblems.${problem}`, { defaultValue: t('errors.PASSWORD_WEAK') });
      return t(`errors.${err.code}`, { defaultValue: err.message || t('errors.generic') });
    }
    return t('errors.generic');
  };
}

let configCache: Promise<AuthConfig> | null = null;
function useAuthConfig(): AuthConfig | null {
  const [cfg, setCfg] = useState<AuthConfig | null>(null);
  useEffect(() => {
    configCache ??= api<AuthConfig>('GET', '/auth/config').catch((e) => {
      configCache = null;
      throw e;
    });
    configCache.then(setCfg).catch(() => setCfg({ registration: 'open', captcha_site_key: null }));
  }, []);
  return cfg;
}

function applySignIn(res: SignInResult): void {
  // The address typed during sign-up must not be shown to the next person on this device.
  sessionStorage.removeItem('note_me.email');
  savePrefs({ locale: res.user.locale, captureShortcut: res.user.settings.capture_shortcut ?? DEFAULT_SHORTCUT });
}

function Frame({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <main className="login">
      <div className="login-lang">
        <LanguageSwitch />
      </div>
      <div className={`login-card${wide ? ' wide' : ''}`}>
        <img src="/icons/icon.svg" alt="" width={48} height={48} />
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function ErrorText({ text, id }: { text: string | null; id?: string }) {
  return text ? (
    <p id={id} className="error" role="alert">
      {text}
    </p>
  ) : null;
}

function LinkButton({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={to}
      className="link"
      onClick={(e) => {
        e.preventDefault();
        goPath(to);
      }}
    >
      {children}
    </a>
  );
}

export function AuthPages({ mode, onSignedIn, ssoNotice }: { mode: AuthMode; onSignedIn: (res: SignInResult) => void; ssoNotice?: boolean }) {
  switch (mode) {
    case 'register':
      return <RegisterPage />;
    case 'check-email':
      return <CheckEmailPage />;
    case 'verify':
      return <VerifyPage onSignedIn={onSignedIn} />;
    case 'forgot':
      return <ForgotPage />;
    case 'reset':
      return <ResetPage />;
    case 'privacy':
      return <PrivacyPage />;
    default:
      return <LoginPage onSignedIn={onSignedIn} ssoNotice={ssoNotice} />;
  }
}

function LoginPage({ onSignedIn, ssoNotice }: { onSignedIn: (res: SignInResult) => void; ssoNotice?: boolean }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const cfg = useAuthConfig();
  const [email, setEmail] = useState(() => sessionStorage.getItem('note_me.email') ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!email || !password || busy) return;
    setBusy(true);
    setError(null);
    setUnverified(false);
    try {
      const res = await api<SignInResult>('POST', '/auth/login', { email, password });
      applySignIn(res);
      onSignedIn(res);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') setUnverified(true);
      else setError(errText(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    await api('POST', '/auth/resend-verification', { email }).catch(() => {});
    setResent(true);
  }

  return (
    <Frame title={t('login.title')}>
      <p className="muted">{t('login.subtitle')}</p>
      {ssoNotice && <p className="notice">{t('sso.loginNotice')}</p>}
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span>{t('login.email')}</span>
          <input type="email" name="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          <span>{t('login.password')}</span>
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? 'login-error' : undefined}
            required
          />
        </label>
        <ErrorText id="login-error" text={error} />
        {unverified && (
          <div className="notice" role="alert">
            <p>{t('login.notVerified')}</p>
            {resent ? <p className="ok">{t('auth.checkEmail.resent')}</p> : (
              <button type="button" className="btn small" onClick={() => void resend()}>
                {t('login.resend')}
              </button>
            )}
          </div>
        )}
        <button className="btn primary wide" type="submit" disabled={busy || !email || !password}>
          {busy ? t('login.submitting') : t('login.submit')}
        </button>
      </form>
      <p className="auth-links">
        <LinkButton to="/forgot-password">{t('login.forgot')}</LinkButton>
      </p>
      {cfg && cfg.registration !== 'closed' && (
        <p className="auth-links">
          {t('login.noAccount')} <LinkButton to="/register">{t('login.toRegister')}</LinkButton>
        </p>
      )}
    </Frame>
  );
}

function strength(pw: string): 'too_short' | 'weak' | 'good' | 'strong' {
  const n = [...pw].length;
  if (n < PASSWORD_MIN) return 'too_short';
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^\w\s]/, /\s/, /[^\x00-\x7f]/].filter((r) => r.test(pw)).length;
  const score = n + variety * 2;
  return score >= 24 ? 'strong' : score >= 16 ? 'good' : 'weak';
}

function StrengthMeter({ password }: { password: string }) {
  const { t } = useTranslation();
  if (!password) return null;
  const s = strength(password);
  const level = { too_short: 1, weak: 2, good: 3, strong: 4 }[s];
  return (
    <div className="strength" aria-live="polite">
      <div className={`strength-bar s${level}`} role="meter" aria-valuemin={1} aria-valuemax={4} aria-valuenow={level} aria-label={t('auth.strength.label')}>
        <span style={{ width: `${level * 25}%` }} />
      </div>
      <span className="small muted">{t(`auth.strength.${s}`)}</span>
    </div>
  );
}

/** Cloudflare Turnstile widget, only when the server has it switched on. */
function Captcha({ siteKey, onToken }: { siteKey: string; onToken: (token: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const w = window as unknown as { turnstile?: { render: (el: HTMLElement, o: object) => string; remove: (id: string) => void } };
    let id: string | undefined;
    const render = () => {
      if (ref.current && w.turnstile) id = w.turnstile.render(ref.current, { sitekey: siteKey, callback: onToken, 'expired-callback': () => onToken('') });
    };
    if (w.turnstile) render();
    else {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = render;
      document.head.appendChild(s);
    }
    return () => {
      if (id && w.turnstile) w.turnstile.remove(id);
    };
  }, [siteKey]);
  return <div ref={ref} className="captcha" />;
}

function RegisterPage() {
  const { t, i18n } = useTranslation();
  const errText = useErrorText();
  const cfg = useAuthConfig();
  const [form, setForm] = useState({ email: '', display_name: '', password: '', confirm: '', invite_code: '', accept_terms: false });
  const [captcha, setCaptcha] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string; checked?: boolean; type?: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? !!e.target.checked : e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (form.password !== form.confirm) return setError(t('auth.register.mismatch'));
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/auth/register', {
        email: form.email,
        password: form.password,
        display_name: form.display_name,
        accept_terms: form.accept_terms,
        locale: i18n.language === 'en' ? 'en' : 'th',
        ...(cfg?.registration === 'invite' ? { invite_code: form.invite_code } : {}),
        ...(cfg?.captcha_site_key ? { captcha_token: captcha } : {}),
      });
      sessionStorage.setItem('note_me.email', form.email.trim());
      goPath('/check-email');
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  if (cfg?.registration === 'closed') {
    return (
      <Frame title={t('auth.register.title')}>
        <p className="muted">{t('auth.register.closed')}</p>
        <LinkButton to="/login">{t('auth.back')}</LinkButton>
      </Frame>
    );
  }

  return (
    <Frame title={t('auth.register.title')}>
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span>{t('login.email')}</span>
          <input type="email" autoComplete="email" autoFocus value={form.email} onChange={set('email')} maxLength={254} required />
        </label>
        <label className="field">
          <span>{t('auth.register.displayName')}</span>
          <input type="text" autoComplete="nickname" value={form.display_name} onChange={set('display_name')} maxLength={80} />
        </label>
        <label className="field">
          <span>{t('auth.register.password')}</span>
          <input type="password" autoComplete="new-password" minLength={PASSWORD_MIN} value={form.password} onChange={set('password')} required aria-describedby="pw-hint" />
        </label>
        <StrengthMeter password={form.password} />
        <p id="pw-hint" className="muted small">{t('auth.register.hint')}</p>
        <label className="field">
          <span>{t('auth.register.confirm')}</span>
          <input type="password" autoComplete="new-password" minLength={PASSWORD_MIN} value={form.confirm} onChange={set('confirm')} required />
        </label>
        {cfg?.registration === 'invite' && (
          <label className="field">
            <span>{t('auth.register.invite')}</span>
            <input type="text" autoComplete="off" value={form.invite_code} onChange={set('invite_code')} required />
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={form.accept_terms} onChange={set('accept_terms')} required />
          <span>
            <Trans i18nKey="auth.register.terms" components={[<a key="0" href="/privacy" target="_blank" rel="noopener" />]} />
          </span>
        </label>
        {cfg?.captcha_site_key && <Captcha siteKey={cfg.captcha_site_key} onToken={setCaptcha} />}
        <ErrorText text={error} />
        <button className="btn primary wide" type="submit" disabled={busy || !form.accept_terms || (!!cfg?.captcha_site_key && !captcha)}>
          {busy ? t('auth.register.submitting') : t('auth.register.submit')}
        </button>
      </form>
      <p className="auth-links">
        {t('auth.register.haveAccount')} <LinkButton to="/login">{t('auth.register.toLogin')}</LinkButton>
      </p>
    </Frame>
  );
}

function CheckEmailPage() {
  const { t } = useTranslation();
  const email = sessionStorage.getItem('note_me.email') ?? '';
  const [resent, setResent] = useState(false);
  return (
    <Frame title={t('auth.checkEmail.title')}>
      <p>{t('auth.checkEmail.body', { email })}</p>
      <p className="muted small">{t('auth.checkEmail.spam')}</p>
      {resent ? (
        <p className="ok">{t('auth.checkEmail.resent')}</p>
      ) : (
        email && (
          <button type="button" className="btn" onClick={() => void api('POST', '/auth/resend-verification', { email }).catch(() => {}).then(() => setResent(true))}>
            {t('auth.checkEmail.resend')}
          </button>
        )
      )}
      <p className="auth-links">
        <LinkButton to="/login">{t('auth.back')}</LinkButton>
      </p>
    </Frame>
  );
}

function VerifyPage({ onSignedIn }: { onSignedIn: (res: SignInResult) => void }) {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [token] = useState(tokenFromHash);
  const [error, setError] = useState<string | null>(token ? null : t('auth.noToken'));
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<SignInResult>('POST', '/auth/verify-email', { token });
      applySignIn(res);
      onSignedIn(res);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Frame title={t('auth.verify.title')}>
      <p className="muted">{t('auth.verify.body')}</p>
      <ErrorText text={error} />
      {error && token && <p className="muted small">{t('auth.verify.expired')}</p>}
      <button type="button" className="btn primary wide" disabled={!token || busy} onClick={() => void confirm()}>
        {t('auth.verify.submit')}
      </button>
      <p className="auth-links">
        <LinkButton to="/login">{t('auth.back')}</LinkButton>
      </p>
    </Frame>
  );
}

function ForgotPage() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [email, setEmail] = useState(() => sessionStorage.getItem('note_me.email') ?? '');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api('POST', '/auth/forgot-password', { email });
      setSent(true);
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <Frame title={t('auth.forgot.title')}>
      {sent ? (
        <p className="ok" role="status">{t('auth.forgot.sent')}</p>
      ) : (
        <form className="stack" onSubmit={submit}>
          <p className="muted">{t('auth.forgot.body')}</p>
          <label className="field">
            <span>{t('login.email')}</span>
            <input type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <ErrorText text={error} />
          <button className="btn primary wide" type="submit" disabled={!email}>
            {t('auth.forgot.submit')}
          </button>
        </form>
      )}
      <p className="auth-links">
        <LinkButton to="/login">{t('auth.back')}</LinkButton>
      </p>
    </Frame>
  );
}

function ResetPage() {
  const { t } = useTranslation();
  const errText = useErrorText();
  const [token] = useState(tokenFromHash);
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(token ? null : t('auth.noToken'));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw !== again) return setError(t('auth.register.mismatch'));
    setError(null);
    try {
      await api('POST', '/auth/reset-password', { token, new_password: pw });
      setDone(true);
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <Frame title={t('auth.reset.title')}>
      {done ? (
        <p className="ok" role="status">{t('auth.reset.done')}</p>
      ) : (
        <form className="stack" onSubmit={submit}>
          <label className="field">
            <span>{t('settings.newPassword')}</span>
            <input type="password" autoComplete="new-password" autoFocus minLength={PASSWORD_MIN} value={pw} onChange={(e) => setPw(e.target.value)} required />
          </label>
          <StrengthMeter password={pw} />
          <label className="field">
            <span>{t('auth.register.confirm')}</span>
            <input type="password" autoComplete="new-password" minLength={PASSWORD_MIN} value={again} onChange={(e) => setAgain(e.target.value)} required />
          </label>
          <ErrorText text={error} />
          <button className="btn primary wide" type="submit" disabled={!token}>
            {t('auth.reset.submit')}
          </button>
        </form>
      )}
      <p className="auth-links">
        <LinkButton to="/login">{t('auth.back')}</LinkButton>
      </p>
    </Frame>
  );
}

function PrivacyPage() {
  const { t } = useTranslation();
  const sections = t('legal.sections', { returnObjects: true }) as [string, string][];
  return (
    <Frame title={t('legal.title')} wide>
      <div className="legal">
        {sections.map(([h, p]) => (
          <section key={h}>
            <h2>{h}</h2>
            <p>{p}</p>
          </section>
        ))}
      </div>
      <p className="auth-links">
        <a className="link" href="#" onClick={(e) => { e.preventDefault(); if (history.length > 1) history.back(); else goPath('/'); }}>
          {t('legal.back')}
        </a>
      </p>
    </Frame>
  );
}
