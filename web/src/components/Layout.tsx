import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { db } from '../lib/db.ts';
import { useLinkedApp } from '../lib/linkedApp.ts';
import { getAccount } from '../lib/prefs.ts';
import { createBlankNote } from '../lib/repo.ts';
import { navigate, openNote } from '../lib/route.ts';
import { Icon, type IconName } from './Icon.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { LogoutDialog } from './Logout.tsx';
import type { Tab } from './NoteBoard.tsx';
import { SiteFooter } from './SiteFooter.tsx';
import { SyncIndicator } from './SyncIndicator.tsx';

export type Page = Tab | 'settings';

const NAV: { id: Page; key: string; icon: IconName }[] = [
  { id: 'inbox', key: 'tabs.inbox', icon: 'inbox' },
  { id: 'active', key: 'tabs.all', icon: 'notes' },
  { id: 'trash', key: 'tabs.trash', icon: 'trash' },
  { id: 'settings', key: 'settings.title', icon: 'settings' },
];

function useAccount() {
  const [account, setAccountState] = useState(getAccount);
  useEffect(() => {
    const update = () => setAccountState(getAccount());
    window.addEventListener('note-me:account', update);
    return () => window.removeEventListener('note-me:account', update);
  }, []);
  return account;
}

function Brand() {
  return (
    <span className="brand">
      <img src="/icons/icon.svg" alt="" width={36} height={36} />
      <span className="brand-name">note_me</span>
    </span>
  );
}

/** Phones: who is signed in, language and sign-out, one tap from every page. */
function AccountMenu({ name, email, onLogout }: { name: string; email: string; onLogout: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  return (
    <div className="account-menu" ref={ref} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <button type="button" className="avatar" aria-label={t('account.menu')} aria-expanded={open} onClick={() => setOpen(!open)}>
        {[...name][0]?.toUpperCase()}
      </button>
      {open && (
        <div className="account-pop">
          <p className="small muted">{t('account.signedInAs', { name: email })}</p>
          <LanguageSwitch />
          <button
            type="button"
            className="btn wide"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
          >
            <Icon name="logout" size={18} />
            {t('settings.logout')}
          </button>
        </div>
      )}
    </div>
  );
}

/** The frame around every signed-in page: a side menu on wide screens, a header and bottom tabs on phones. */
export function Layout({ page, onTab, children }: { page: Page; onTab?: (t: Tab) => void; children: ReactNode }) {
  const { t } = useTranslation();
  const account = useAccount();
  const linked = useLinkedApp();
  const [leaving, setLeaving] = useState(false);
  const inboxCount = useLiveQuery(() => db.notes.where('status').equals('inbox').filter((n) => !n.deleted_at).count(), [], 0);
  const name = account?.display_name || account?.email || '';

  function go(id: Page) {
    if (id === 'settings') return navigate('/settings');
    sessionStorage.setItem('note_me.tab', id);
    if (onTab) onTab(id);
    else navigate('/');
  }

  const item = ({ id, key, icon }: (typeof NAV)[number], size: number) => (
    <button key={id} type="button" className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}>
      <span className="nav-icon">
        <Icon name={icon} size={size} />
        {id === 'inbox' && inboxCount > 0 && <span className="count">{inboxCount}</span>}
      </span>
      {t(key)}
    </button>
  );
  const linkedTitle = linked ? t('appSwitch.title', { name: linked.name }) : undefined;

  return (
    <div className="app">
      <aside className="sidebar">
        <Brand />
        <nav className="side-nav" aria-label={t('tabs.label')}>
          {NAV.map((n) => item(n, 20))}
          {linked && (
            <a className="app-switch" href={linked.url} title={linkedTitle}>
              <Icon name="savings" size={20} />
              {linked.name}
            </a>
          )}
        </nav>
        <div className="sidebar-foot">
          {account && (
            <div className="sidebar-account" title={account.email}>
              <span className="avatar" aria-hidden="true">
                {[...name][0]?.toUpperCase()}
              </span>
              <span className="sidebar-name">{name}</span>
            </div>
          )}
          <div className="sidebar-row">
            <LanguageSwitch />
            <SyncIndicator />
          </div>
          <button type="button" className="btn quiet logout-btn" onClick={() => setLeaving(true)}>
            <Icon name="logout" size={20} />
            {t('settings.logout')}
          </button>
        </div>
      </aside>

      <div className="app-main">
        <header className="mobile-top">
          <Brand />
          <SyncIndicator />
          {linked && (
            <a className="icon-btn" href={linked.url} aria-label={linkedTitle} title={linkedTitle}>
              <Icon name="savings" size={24} />
            </a>
          )}
          {account && <AccountMenu name={name} email={account.email} onLogout={() => setLeaving(true)} />}
        </header>
        <main className="content">{children}</main>
        <SiteFooter />
      </div>

      <nav className="tabbar" aria-label={t('tabs.label')}>
        {NAV.slice(0, 2).map((n) => item(n, 24))}
        <button type="button" className="tab-add" onClick={async () => openNote(await createBlankNote())}>
          <span className="tab-add-mark">
            <Icon name="plus" size={28} />
          </span>
          {t('note.new')}
        </button>
        {NAV.slice(2).map((n) => item(n, 24))}
      </nav>

      {leaving && <LogoutDialog onClose={() => setLeaving(false)} />}
    </div>
  );
}
