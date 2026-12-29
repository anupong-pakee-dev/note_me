import { useTranslation } from 'react-i18next';
import { LOCALES, isLocale, loadPrefs, savePrefs, isSignedIn, type Locale } from '../lib/prefs.ts';
import { api } from '../lib/api.ts';

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  const current = isLocale(i18n.language) ? i18n.language : 'th';

  function choose(locale: Locale) {
    if (locale === loadPrefs().locale) return;
    savePrefs({ locale });
    if (isSignedIn()) void api('PATCH', '/account/settings', { locale }).catch(() => {});
  }

  return (
    <div className="seg lang-switch" role="group" aria-label={t('lang.label')}>
      {LOCALES.map((l) => (
        <button key={l} type="button" lang={l} className={current === l ? 'on' : ''} aria-pressed={current === l} onClick={() => choose(l)}>
          {t(`lang.${l}`)}
        </button>
      ))}
    </div>
  );
}
