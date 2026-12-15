import { useEffect, useState } from 'react';
import { api } from './api.ts';

// The other app that shares note_me accounts (single sign-on), e.g. the budget app.
// Kept on the device so the switch button also shows offline.

export interface LinkedApp {
  name: string;
  url: string;
}

const KEY = 'note_me.linked_app';

function cached(): LinkedApp | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as LinkedApp | null;
    return v && typeof v.name === 'string' && /^https?:\/\//.test(v.url) ? v : null;
  } catch {
    return null;
  }
}

export function useLinkedApp(): LinkedApp | null {
  const [app, setApp] = useState<LinkedApp | null>(cached);
  useEffect(() => {
    api<{ linked_app: LinkedApp | null }>('GET', '/auth/config')
      .then((c) => {
        if (c.linked_app) localStorage.setItem(KEY, JSON.stringify(c.linked_app));
        else localStorage.removeItem(KEY);
        setApp(c.linked_app ? cached() : null);
      })
      .catch(() => {}); // offline: keep the cached one
  }, []);
  return app;
}
