import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { captureNote } from '../lib/repo.ts';
import { Icon } from './Icon.tsx';
import { FOCUS_CAPTURE } from '../lib/route.ts';
import { loadPrefs } from '../lib/prefs.ts';

// Always at the top; Enter saves to the inbox instantly, even offline (FR-4).
export function CaptureBox({ autoFocus }: { autoFocus: boolean }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [flash, setFlash] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const focus = () => ref.current?.focus();
    window.addEventListener(FOCUS_CAPTURE, focus);
    return () => window.removeEventListener(FOCUS_CAPTURE, focus);
  }, []);

  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + border, 240)}px`;
    el.style.overflowY = el.scrollHeight + border > 240 ? 'auto' : 'hidden';
  }, [text]);

  async function save() {
    const value = text;
    if (!value.trim()) return;
    setText('');
    await captureNote(value);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 1800);
  }

  return (
    <div className="capture">
      <label htmlFor="capture-input" className="sr-only">
        {t('capture.label')}
      </label>
      <div className="capture-row">
        <textarea
          id="capture-input"
          ref={ref}
          rows={1}
          value={text}
          placeholder={t('capture.placeholder')}
          enterKeyHint="done"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void save();
            } else if (e.key === 'Escape') {
              ref.current?.blur();
            }
          }}
        />
        <button
          type="button"
          className="send-btn"
          aria-label={t('capture.save')}
          title={t('capture.save')}
          disabled={!text.trim()}
          onClick={() => {
            void save();
            ref.current?.focus();
          }}
        >
          <Icon name="send" size={22} />
        </button>
      </div>
      <span className={`capture-hint ${flash ? 'flash' : ''}`} aria-live="polite">
        {flash ? (
          <>
            <Icon name="check" size={15} /> {t('capture.saved')}
          </>
        ) : (
          t('capture.hint', { shortcut: loadPrefs().captureShortcut })
        )}
      </span>
    </div>
  );
}
