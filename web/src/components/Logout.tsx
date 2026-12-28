import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api.ts';
import { db } from '../lib/db.ts';
import { clearLocalData } from '../lib/repo.ts';
import { navigate } from '../lib/route.ts';
import { stopSync, syncNow } from '../lib/sync.ts';
import { Confirm } from './Confirm.tsx';
import { Icon } from './Icon.tsx';

async function logout(clear: boolean): Promise<void> {
  if (!clear) await syncNow();
  try {
    await api('POST', '/auth/logout');
  } catch {
    // Offline: the server session expires on its own or can be revoked from another device.
  }
  stopSync();
  if (clear) await clearLocalData();
  window.dispatchEvent(new Event('note-me:auth-lost'));
  navigate('/');
}

/** Asks once before signing out, and warns when that would lose changes. The one way out, wherever the button is. */
export function LogoutDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [clear, setClear] = useState(false);
  const pending = useLiveQuery(() => db.outbox.count(), [], 0);
  return (
    <Confirm
      title={t('logout.title')}
      body={t('logout.body')}
      confirm={t('settings.logout')}
      cancel={t('logout.stay')}
      working={t('logout.working')}
      onConfirm={() => logout(clear)}
      onClose={onClose}
    >
      <label className="check">
        <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />
        {t('settings.clearLocal')}
      </label>
      {clear && pending > 0 && (
        <p className="warn" role="alert">
          <Icon name="warn" size={16} /> {t('settings.unsyncedWarning', { count: pending })}
        </p>
      )}
    </Confirm>
  );
}
