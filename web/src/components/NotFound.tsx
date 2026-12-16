import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Blossom } from './Blossom.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';

/** An address note_me doesn't know: a sakura "404" with a way home. */
export function NotFound({ address, onHome }: { address: string; onHome: () => void }) {
  const { t } = useTranslation();
  const canGoBack = window.history.length > 1;

  useEffect(() => {
    const before = document.title;
    document.title = `${t('notFound.title')} · note_me`;
    return () => {
      document.title = before;
    };
  }, [t]);

  return (
    <main className="login">
      <div className="login-lang">
        <LanguageSwitch />
      </div>
      <div className="login-card nf-card">
        <p className="nf-code" aria-label="404">
          <span aria-hidden="true">4</span>
          <Blossom size={88} className="nf-blossom" />
          <span aria-hidden="true">4</span>
        </p>
        <h1>{t('notFound.title')}</h1>
        <p className="muted">{t('notFound.body')}</p>
        <p className="nf-path">
          <span className="muted small">{t('notFound.address')}</span>
          <code>{address}</code>
        </p>
        <div className="nf-actions">
          <button type="button" className="btn primary" onClick={onHome}>
            {t('notFound.home')}
          </button>
          {canGoBack && (
            <button type="button" className="btn" onClick={() => history.back()}>
              {t('notFound.back')}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
