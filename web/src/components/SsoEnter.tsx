import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { finishEnter, startEnter } from '../lib/ssoEnter.ts';
import { AuthShell } from './AuthShell.tsx';
import { Blossom } from './Blossom.tsx';
import type { SignInResult } from './AuthPages.tsx';

/** /sso/enter — on the way in from the linked app. `onDone` gets null when it did not work: carry on as before. */
export function SsoEnter({ onDone }: { onDone: (res: SignInResult | null, next: string) => void }) {
  const { t } = useTranslation();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // a code is good for one try only
    started.current = true;
    const hash = location.hash;
    const params = new URLSearchParams(hash.slice(1));
    if (params.has('state') || params.has('error')) {
      history.replaceState(null, '', location.pathname); // keep the code out of the history
      finishEnter<SignInResult>(params).then(
        ({ result, next }) => onDone(result, next),
        () => onDone(null, '/'),
      );
    } else {
      startEnter(hash).catch(() => onDone(null, hash.startsWith('#/') ? hash.slice(1) : '/'));
    }
  }, []);

  return (
    <AuthShell title={t('sso.entering')} plain className="entering">
      <Blossom size={64} />
      <p role="status">{t('sso.entering')}</p>
    </AuthShell>
  );
}
