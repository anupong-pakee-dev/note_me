import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import th from '../locales/th.json';
import en from '../locales/en.json';
import { loadPrefs } from './prefs.ts';

// Adding a language later = adding one more locale file here.
void i18n.use(initReactI18next).init({
  resources: { th: { translation: th }, en: { translation: en } },
  lng: loadPrefs().locale,
  fallbackLng: 'th',
  interpolation: { escapeValue: false }, // React already escapes text
});

function syncLang(): void {
  const lng = loadPrefs().locale;
  if (i18n.language !== lng) void i18n.changeLanguage(lng);
  document.documentElement.lang = lng;
}
syncLang();
window.addEventListener('note-me:prefs', syncLang);

export default i18n;
