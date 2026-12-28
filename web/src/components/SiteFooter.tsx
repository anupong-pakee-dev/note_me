import { useTranslation } from 'react-i18next';
import { goPath } from '../lib/route.ts';
import { SITE } from '../lib/site.ts';

/** Copyright, policy link and version. `auth` drops the copyright and sits on a glass chip over the sign-in backdrop. */
export function SiteFooter({ variant = 'app' }: { variant?: 'app' | 'auth' }) {
  const { t } = useTranslation();
  return (
    <footer className={`site-footer site-footer-${variant}`}>
      {variant === 'app' && (
        <p className="site-footer-copy">
          © {new Date().getFullYear()} {SITE.owner} · {t('footer.rights')}
        </p>
      )}
      <nav className="site-footer-links" aria-label={t('footer.label')}>
        <a
          href="/privacy"
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return; // a new tab or window, as asked
            e.preventDefault();
            if (location.pathname !== '/privacy') goPath('/privacy');
            window.scrollTo(0, 0);
          }}
        >
          {t('footer.privacy')}
        </a>
        <span className="site-footer-version">v{SITE.version}</span>
      </nav>
    </footer>
  );
}
