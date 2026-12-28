import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dismissToast, showToast, useToasts, type Toast } from '../lib/toast.ts';
import { Blossom } from './Blossom.tsx';
import { Icon } from './Icon.tsx';

/** The stack of status notices, once per screen. */
export function Toasts() {
  const toasts = useToasts();
  const urgent = toasts.filter((t) => t.kind === 'error');
  const polite = toasts.filter((t) => t.kind !== 'error');
  return (
    <div className="toasts">
      {/* Errors are read out at once, the rest when the screen reader is free. */}
      <div role="alert" aria-live="assertive" className="toast-region">
        {urgent.map((t) => (
          <ToastCard key={t.id} t={t} />
        ))}
      </div>
      <div role="status" aria-live="polite" className="toast-region">
        {polite.map((t) => (
          <ToastCard key={t.id} t={t} />
        ))}
      </div>
    </div>
  );
}

function ToastCard({ t: n }: { t: Toast }) {
  const { t } = useTranslation();
  const paused = usePausableTimer(n.duration, () => dismissToast(n.id));
  return (
    <div
      className={`toast toast-${n.kind}`}
      onMouseEnter={() => paused.set('hover', true)}
      onMouseLeave={() => paused.set('hover', false)}
      onFocus={() => paused.set('focus', true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && paused.set('focus', false)}
    >
      <Blossom kind={n.kind} size={34} className="toast-blossom" />
      <div className="toast-text">
        <strong className="toast-title">{n.title ?? t(`toast.kind.${n.kind}`)}</strong>
        <span className="toast-message">{n.message}</span>
      </div>
      {n.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            n.action!.run();
            dismissToast(n.id);
          }}
        >
          {n.action.label}
        </button>
      )}
      <button type="button" className="toast-close" aria-label={t('toast.close')} onClick={() => dismissToast(n.id)}>
        <Icon name="close" size={18} />
      </button>
      {n.duration !== null && (
        // Shows the time left; the clock itself is usePausableTimer (it also runs with reduced motion).
        <span className="toast-timer" style={{ animationDuration: `${n.duration}ms`, animationPlayState: paused.on ? 'paused' : 'running' }} />
      )}
    </div>
  );
}

/** Calls done after ms, but not while the pointer or keyboard focus is on the notice. */
function usePausableTimer(ms: number | null, done: () => void) {
  const [why, setWhy] = useState({ hover: false, focus: false });
  const left = useRef(ms ?? 0);
  const doneRef = useRef(done);
  doneRef.current = done;
  const on = why.hover || why.focus;
  useEffect(() => {
    if (ms === null || on) return;
    const start = Date.now();
    const timer = window.setTimeout(() => doneRef.current(), left.current);
    return () => {
      window.clearTimeout(timer);
      left.current -= Date.now() - start;
    };
  }, [ms, on]);
  return { on, set: (k: 'hover' | 'focus', v: boolean) => setWhy((w) => (w[k] === v ? w : { ...w, [k]: v })) };
}

/** Says when the connection drops and comes back. Notes keep working offline either way. */
export function ConnectionToasts() {
  const { t } = useTranslation();
  useEffect(() => {
    const off = () => showToast(t('toast.offline'), { kind: 'warning', title: t('toast.offlineTitle'), key: 'connection' });
    const on = () => showToast(t('toast.online'), { kind: 'success', key: 'connection' });
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    return () => {
      window.removeEventListener('offline', off);
      window.removeEventListener('online', on);
    };
  }, [t]);
  return null;
}
