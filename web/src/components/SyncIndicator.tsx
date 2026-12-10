import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { db } from '../lib/db.ts';
import { syncNow, useSyncStatus } from '../lib/sync.ts';
import { formatDateTime } from '../lib/dates.ts';

// Offline is a normal state here, so it is shown calmly, not as an error (FR-9.4).
export function SyncIndicator() {
  const { t, i18n } = useTranslation();
  const status = useSyncStatus();
  const pending = useLiveQuery(() => db.outbox.count(), [], 0);
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  let kind: 'ok' | 'busy' | 'offline' | 'error' | 'pending';
  let label: string;
  if (status.phase === 'syncing') {
    kind = 'busy';
    label = t('sync.syncing');
  } else if (status.phase === 'error') {
    kind = 'error';
    label = t('sync.error');
  } else if (!online || status.phase === 'offline') {
    kind = 'offline';
    label = pending ? `${t('sync.offline')} · ${t('sync.pending', { count: pending })}` : t('sync.offline');
  } else if (pending) {
    kind = 'pending';
    label = t('sync.pending', { count: pending });
  } else {
    kind = 'ok';
    label = t('sync.synced');
  }

  const title = status.lastSyncedAt ? t('sync.lastSynced', { date: formatDateTime(status.lastSyncedAt, i18n.language) }) : undefined;

  return (
    <button type="button" className={`sync sync-${kind}`} onClick={() => void syncNow()} title={title} aria-live="polite">
      <span className="dot" aria-hidden="true" />
      <span className="sync-label">{label}</span>
    </button>
  );
}
