import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthBackdrop } from './AuthBackdrop.tsx';
import { Icon } from './Icon.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { PetalRain } from './PetalRain.tsx';
import { SiteFooter } from './SiteFooter.tsx';

/** The sakura landscape around every page outside the app: signing in, terms, 404. */
export function AuthShell({ title, children, wide, plain, className = '' }: { title: string; children: ReactNode; wide?: boolean; plain?: boolean; className?: string }) {
  const { t } = useTranslation();
  return (
    <div className="auth-page">
      <AuthBackdrop />
      <div className="auth-layout">
        <header className="auth-top">
          <span className="brand auth-chip">
            <img src="/icons/icon.svg" alt="" width={36} height={36} />
            note_me
          </span>
          <LanguageSwitch />
        </header>
        <div className={`auth-body${wide || plain ? ' centered' : ''}`}>
          {!wide && !plain && (
            <div className="auth-tagline">
              <p className="auth-tagline-head">{t('auth.tagline')}</p>
              <p className="auth-tagline-sub">{t('auth.taglineSub')}</p>
              <ul className="auth-features">
                <li>
                  <Icon name="inbox" size={16} />
                  {t('capture.label')}
                </li>
                <li>
                  <Icon name="check" size={16} />
                  {t('auth.featureTodo')}
                </li>
                <li>
                  <Icon name="cloud" size={16} />
                  {t('auth.featureOffline')}
                </li>
              </ul>
            </div>
          )}
          <main className={`login-card ${wide ? 'wide' : ''} ${className}`}>
            {!plain && (
              <span className="auth-emblem" aria-hidden="true">
                <Icon name="sakura" size={22} />
              </span>
            )}
            {!plain && <h1>{title}</h1>}
            {children}
          </main>
        </div>
        <SiteFooter variant="auth" />
      </div>
      <PetalRain />
    </div>
  );
}
