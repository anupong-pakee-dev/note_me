import { useTranslation } from 'react-i18next';
import { loadPrefs, savePrefs, isSignedIn, type Locale } from '../lib/prefs.ts';
import { api } from '../lib/api.ts';

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  const current = (i18n.language === 'en' ? 'en' : 'th') as Locale;

  function choose(locale: Locale) {
    if (locale === loadPrefs().locale) return;
    savePrefs({ locale });
    if (isSignedIn()) void api('PATCH', '/account/settings', { locale }).catch(() => {});
  }

  return (
    <div className="seg" role="group" aria-label={t('lang.label')}>
      {(['th', 'en'] as const).map((l) => (
        <button key={l} type="button" className={current === l ? 'on' : ''} aria-pressed={current === l} onClick={() => choose(l)}>
          {t(`lang.${l}`)}
        </button>
      ))}
    </div>
  );
}
