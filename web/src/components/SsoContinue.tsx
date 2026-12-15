import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, NetworkError } from '../lib/api.ts';
import { clearSsoRequest, ssoRequest } from '../lib/sso.ts';
import { goPath } from '../lib/route.ts';

/**
 * /sso/authorize — another app (e.g. the budget app) asked to sign this person in.
 * The request goes out as a same-origin POST, so the SameSite=Strict session cookie
 * is sent even when the person arrived here from another site.
 */
export function SsoContinue() {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const search = ssoRequest();
    if (!search) {
      goPath('/', true);
      return;
    }
    const q = new URLSearchParams(search);
    let alive = true;
    setError(null);
    api<{ redirect: string }>('POST', '/sso/authorize', {
      client_id: q.get('client_id'),
      redirect_uri: q.get('redirect_uri'),
      state: q.get('state'),
      code_challenge: q.get('code_challenge'),
      code_challenge_method: q.get('code_challenge_method'),
    })
      .then((res) => {
        clearSsoRequest();
        location.replace(res.redirect);
      })
      .catch((err) => {
        if (!alive) return;
        // 401: the app shows the sign-in page and comes back here afterwards.
        if (err instanceof ApiError && err.status === 401) return;
        if (err instanceof NetworkError) setError(t('login.offline'));
        else {
          clearSsoRequest();
          setError(err instanceof ApiError ? t(`errors.${err.code}`, { defaultValue: err.message }) : t('errors.generic'));
        }
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  return (
    <main className="login">
      <div className="login-card">
        <img src="/icons/icon.svg" alt="" width={48} height={48} />
        <h1>{t('sso.title')}</h1>
        {error ? (
          <>
            <p className="error" role="alert">{error}</p>
            {ssoRequest() && (
              <button type="button" className="btn primary wide" onClick={() => setAttempt((n) => n + 1)}>
                {t('sso.retry')}
              </button>
            )}
            <p className="auth-links">
              <a href="/" className="link" onClick={(e) => { e.preventDefault(); clearSsoRequest(); goPath('/', true); }}>
                {t('sso.toNotes')}
              </a>
            </p>
          </>
        ) : (
          <p className="muted" aria-live="polite">{t('sso.working')}</p>
        )}
      </div>
    </main>
  );
}
