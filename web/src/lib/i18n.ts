import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { loadChunk } from './loadChunk.ts';
import { loadPrefs, type Locale } from './prefs.ts';

// Only the language in use is downloaded; the others load when the person switches.
// Adding a language later = adding one more entry here.
const LOCALES: Record<Locale, () => Promise<{ default: Record<string, unknown> }>> = {
  th: () => import('../locales/th.json'),
  en: () => import('../locales/en.json'),
  ja: () => import('../locales/ja.json'),
};

async function ensureLocale(lng: Locale): Promise<void> {
  if (i18n.hasResourceBundle(lng, 'translation')) return;
  const { default: messages } = await loadChunk(LOCALES[lng]);
  i18n.addResourceBundle(lng, 'translation', messages);
}

async function syncLang(): Promise<void> {
  const lng = loadPrefs().locale;
  await ensureLocale(lng);
  if (i18n.language !== lng) await i18n.changeLanguage(lng);
  document.documentElement.lang = lng;
}

/** Resolves once the current language's text is loaded; main.tsx waits for it before the first render. */
export const i18nReady: Promise<void> = (async () => {
  const lng = loadPrefs().locale;
  await i18n.use(initReactI18next).init({
    resources: {},
    lng,
    fallbackLng: lng,
    interpolation: { escapeValue: false }, // React already escapes text
  });
  await syncLang();
  window.addEventListener('note-me:prefs', () => void syncLang());
})();

export default i18n;
