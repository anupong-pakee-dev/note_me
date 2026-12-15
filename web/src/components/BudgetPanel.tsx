import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError, NetworkError } from '../lib/api.ts';
import { syncNow } from '../lib/sync.ts';
import { showToast } from '../lib/toast.ts';
import { formatDate } from '../lib/dates.ts';
import type { LinkedApp } from '../lib/linkedApp.ts';
import { amountToInput, guessAmount, parseAmount } from '../../../shared/money.ts';

// Income/expense entries in the linked budget app that belong to this note.
// The budget app keeps them; this panel asks it each time, so amounts are current.

interface LinkedEntry {
  id: string;
  type: 'income' | 'expense';
  name: string;
  amount: number; // satang
  occurredOn: string;
  deleted: boolean;
}

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());

function money(satang: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'th' ? 'th-TH' : 'en-GB', { style: 'currency', currency: 'THB' }).format(satang / 100);
}

/** Where an entry is in the budget app (its month, with the entry picked out). */
function entryUrl(app: LinkedApp, e: LinkedEntry): string {
  const url = new URL(app.url);
  url.searchParams.set('month', e.occurredOn.slice(0, 7));
  url.searchParams.set('entry', e.id);
  return url.toString();
}

export function BudgetPanel({
  noteId,
  app,
  title,
  body,
  beforeSend,
}: {
  noteId: string;
  app: LinkedApp;
  title: string;
  body: string;
  /** Saves pending typing so the note is on the server before the entry points at it. */
  beforeSend: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [entries, setEntries] = useState<LinkedEntry[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);

  const load = useCallback(async () => {
    try {
      const r = await api<{ entries: LinkedEntry[] }>('GET', `/linked/entries?note_id=${encodeURIComponent(noteId)}`);
      setEntries(r.entries);
      setLoadErr(null);
    } catch (e) {
      // A note made offline is not on the server yet: nothing can be attached to it so far.
      if (e instanceof ApiError && e.status === 404) setEntries([]);
      else setLoadErr(e instanceof NetworkError ? t('budget.offline') : e instanceof Error ? e.message : String(e));
    }
  }, [noteId, t]);

  useEffect(() => {
    void load();
  }, [load]);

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

  return (
    <section className="budget-panel" aria-labelledby={`budget-${noteId}`}>
      <div className="budget-head">
        <h3 id={`budget-${noteId}`}>
          <span className="app-switch-mark" aria-hidden="true">฿</span> {t('budget.title', { name: app.name })}
        </h3>
        {!open && (
          <button type="button" className="btn small" disabled={!online} onClick={() => setOpen(true)}>
            + {t('budget.add', { name: app.name })}
          </button>
        )}
      </div>

      {!online && <p className="muted small">{t('budget.offline')}</p>}
      {loadErr && online && (
        <p className="error small">
          {loadErr}{' '}
          <button type="button" className="chip" onClick={() => void load()}>
            {t('budget.retry')}
          </button>
        </p>
      )}

      {entries && entries.length > 0 && (
        <ul className="budget-entries">
          {entries.map((e) => (
            <li key={e.id} className={e.deleted ? 'deleted' : undefined}>
              <a href={entryUrl(app, e)} className={`budget-entry ${e.type}`}>
                <span className="budget-amount">
                  {e.type === 'income' ? '+' : '−'}
                  {money(e.amount, i18n.language)}
                </span>
                <span className="budget-name">{e.name}</span>
                <span className="muted small">
                  {t(e.type === 'income' ? 'budget.income' : 'budget.expense')} · {formatDate(e.occurredOn, i18n.language)}
                </span>
                {e.deleted && <span className="tag">{t('budget.deleted')}</span>}
              </a>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <EntryForm
          title={title}
          body={body}
          onCancel={() => setOpen(false)}
          onSend={async (input) => {
            await beforeSend();
            await syncNow();
            await api('POST', '/linked/entries', { note_id: noteId, ...input });
            setOpen(false);
            showToast(t('budget.saved', { name: app.name }));
            await load();
          }}
        />
      )}
    </section>
  );
}

interface EntryInput {
  type: 'income' | 'expense';
  name: string;
  amount: number;
  occurred_on: string;
}

function EntryForm({
  title,
  body,
  onSend,
  onCancel,
}: {
  title: string;
  body: string;
  onSend: (input: EntryInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const firstLine = body.split('\n').find((l) => l.trim())?.trim() ?? '';
  const [type, setType] = useState<'income' | 'expense'>('expense');
  const [name, setName] = useState((title.trim() || firstLine).slice(0, 100));
  const [amount, setAmount] = useState(() => {
    const guess = guessAmount(`${title}\n${body}`);
    return guess ? amountToInput(guess) : '';
  });
  const [date, setDate] = useState(todayIso);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const satang = parseAmount(amount);
    const bad: Record<string, string> = {};
    if (!name.trim()) bad.name = t('budget.nameRequired');
    if (satang === null) bad.amount = t('budget.amountInvalid');
    setFields(bad);
    if (Object.keys(bad).length) return;
    setPending(true);
    try {
      await onSend({ type, name: name.trim(), amount: satang!, occurred_on: date });
    } catch (x) {
      if (x instanceof ApiError && Object.keys(x.fields).length) {
        setFields(Object.fromEntries(Object.keys(x.fields).map((k) => [k, t(k === 'amount' ? 'budget.amountInvalid' : 'budget.fieldInvalid')])));
      } else if (x instanceof ApiError && x.status === 404) setError(t('budget.notSynced'));
      else setError(x instanceof NetworkError ? t('budget.offline') : x instanceof Error ? x.message : String(x));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="budget-form" onSubmit={submit} noValidate>
      <div className="seg" role="radiogroup" aria-label={t('budget.type')}>
        {(['expense', 'income'] as const).map((tp) => (
          <button key={tp} type="button" role="radio" aria-checked={type === tp} className={type === tp ? 'on' : ''} onClick={() => setType(tp)}>
            {t(tp === 'income' ? 'budget.income' : 'budget.expense')}
          </button>
        ))}
      </div>
      <div className="budget-grid">
        <label className="field">
          <span>{t('budget.amount')}</span>
          <input inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!!fields.amount} />
          {fields.amount && <small className="error">{fields.amount}</small>}
        </label>
        <label className="field">
          <span>{t('budget.date')}</span>
          <input type="date" value={date} required onChange={(e) => setDate(e.target.value || todayIso())} />
        </label>
      </div>
      <label className="field">
        <span>{t('budget.name')}</span>
        <input maxLength={100} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!fields.name} />
        {fields.name && <small className="error">{fields.name}</small>}
      </label>
      {error && <p className="error small">{error}</p>}
      <div className="budget-actions">
        <button type="button" className="btn" onClick={onCancel}>
          {t('budget.cancel')}
        </button>
        <button className="btn primary" disabled={pending}>
          {pending ? t('budget.saving') : t('budget.save')}
        </button>
      </div>
    </form>
  );
}
