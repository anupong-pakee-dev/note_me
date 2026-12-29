import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon.tsx';
import { api, ApiError, NetworkError } from '../lib/api.ts';
import { db } from '../lib/db.ts';
import { syncNow } from '../lib/sync.ts';
import { showToast } from '../lib/toast.ts';
import { formatDate } from '../lib/dates.ts';
import type { LinkedApp } from '../lib/linkedApp.ts';
import { ITEM_CHECKED, setRecordedItems, type ItemChecked } from '../lib/budgetLinks.ts';
import { amountToInput, guessAmount, parseAmount } from '../../../shared/money.ts';

// What the linked budget app has attached to this note: income/expense entries,
// savings deposits, and the savings goal whose monthly to-do list this note is.
// The budget app keeps all of it; this panel asks each time, so figures are current.
//
// Nothing goes to the budget app on its own. Ticking an item that looks like money
// only asks; the person checks a filled-in form and presses save.

interface LinkedEntry {
  id: string;
  type: 'income' | 'expense';
  name: string;
  amount: number; // satang
  occurredOn: string;
  noteItemIds: string[];
  deleted: boolean;
}

interface LinkedDeposit {
  id: string;
  goalId: string;
  goalName: string;
  amount: number;
  occurredOn: string;
  noteItemIds: string[];
  deleted: boolean;
}

interface Goal {
  id: string;
  name: string;
  targetAmount: number;
  saved: number;
  targetMonth: string | null;
}

interface Links {
  entries: LinkedEntry[];
  deposits: LinkedDeposit[];
  goals: Goal[];
}

type Kind = 'expense' | 'income' | 'saving';

/** What the form starts with, and where it came from. */
interface Seed {
  kind: Kind;
  name: string;
  amount: number | null;
  goalId?: string;
  item?: { id: string; text: string };
}

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());

function money(satang: number, locale: string): string {
  return new Intl.NumberFormat(locale === 'th' ? 'th-TH' : locale === 'ja' ? 'ja-JP' : 'en-GB', { style: 'currency', currency: 'THB' }).format(satang / 100);
}

function budgetUrl(app: LinkedApp, path: string, params: Record<string, string> = {}): string {
  const url = new URL(path, app.url);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

function errorText(e: unknown, t: (k: string) => string): string {
  if (e instanceof NetworkError) return t('budget.offline');
  return e instanceof Error ? e.message : String(e);
}

export function BudgetPanel({
  noteId,
  app,
  title,
  body,
  isTodo,
  beforeSend,
}: {
  noteId: string;
  app: LinkedApp;
  title: string;
  body: string;
  isTodo: boolean;
  /** Saves pending typing so the note is on the server before anything points at it. */
  beforeSend: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [links, setLinks] = useState<Links | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [seed, setSeed] = useState<Seed | null>(null);
  const [question, setQuestion] = useState<Seed | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const items = useLiveQuery(() => db.items.where('note_id').equals(noteId).toArray(), [noteId]) ?? [];

  const load = useCallback(async () => {
    try {
      const r = await api<Links>('GET', `/linked?note_id=${encodeURIComponent(noteId)}`);
      setLinks(r);
      setLoadErr(null);
    } catch (e) {
      // A note made offline is not on the server yet: nothing can be attached to it so far.
      if (e instanceof ApiError && e.status === 404) setLinks({ entries: [], deposits: [], goals: [] });
      else setLoadErr(errorText(e, t));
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

  /** Items that already became an entry or a deposit (live ones). */
  const recorded = useMemo(() => {
    const ids = new Set<string>();
    for (const x of [...(links?.entries ?? []), ...(links?.deposits ?? [])]) if (!x.deleted) x.noteItemIds.forEach((id) => ids.add(id));
    return ids;
  }, [links]);

  useEffect(() => {
    setRecordedItems(noteId, recorded);
  }, [noteId, recorded]);

  const goal = links?.goals[0] ?? null;

  // A ticked item that names an amount (or belongs to a savings plan): ask, don't save.
  useEffect(() => {
    const onChecked = (e: Event) => {
      const d = (e as CustomEvent<ItemChecked>).detail;
      if (d.noteId !== noteId || recorded.has(d.itemId) || !navigator.onLine) return;
      const amount = guessAmount(d.text);
      if (amount === null && !goal) return;
      setQuestion({
        kind: goal ? 'saving' : 'expense',
        name: d.text.trim().slice(0, 100),
        amount,
        goalId: goal?.id,
        item: { id: d.itemId, text: d.text },
      });
    };
    window.addEventListener(ITEM_CHECKED, onChecked);
    return () => window.removeEventListener(ITEM_CHECKED, onChecked);
  }, [noteId, recorded, goal]);

  // Ticked items with amounts not yet recorded: offered as one total for the whole list.
  const tickedTotal = useMemo(() => {
    let sum = 0;
    const ids: string[] = [];
    for (const it of items) {
      if (!it.done || it.deleted_at || recorded.has(it.id)) continue;
      const a = guessAmount(it.text);
      if (a !== null) {
        sum += a;
        ids.push(it.id);
      }
    }
    return ids.length >= 2 ? { sum, count: ids.length, ids } : null;
  }, [items, recorded]);

  const openForm = () => {
    setQuestion(null);
    const firstLine = body.split('\n').find((l) => l.trim())?.trim() ?? '';
    setSeed({
      kind: goal ? 'saving' : 'expense',
      name: (title.trim() || firstLine).slice(0, 100),
      amount: isTodo ? null : guessAmount(`${title}\n${body}`),
      goalId: goal?.id,
    });
  };

  type Row = { key: string; date: string; entry?: LinkedEntry; deposit?: LinkedDeposit };
  const rows: Row[] = [
    ...(links?.entries ?? []).map((e): Row => ({ key: `e-${e.id}`, date: e.occurredOn, entry: e })),
    ...(links?.deposits ?? []).map((d): Row => ({ key: `d-${d.id}`, date: d.occurredOn, deposit: d })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  return (
    <section className="budget-panel" aria-labelledby={`budget-${noteId}`}>
      <div className="budget-head">
        <h3 id={`budget-${noteId}`}>
          <span className="app-switch-mark" aria-hidden="true">฿</span> {t('budget.title', { name: app.name })}
        </h3>
        {!seed && (
          <button type="button" className="btn small" disabled={!online} onClick={openForm}>
            <Icon name="plus" size={16} />
            {t('budget.add', { name: app.name })}
          </button>
        )}
      </div>

      {goal && (
        <a className="budget-goal" href={budgetUrl(app, '/savings')}>
          <Icon name="savings" size={20} />
          <span>{t('budget.goalPlan', { name: goal.name })}</span>
          <span className="muted small">
            {t('budget.goalProgress', { saved: money(goal.saved, i18n.language), target: money(goal.targetAmount, i18n.language) })}
          </span>
        </a>
      )}

      {!online && <p className="muted small">{t('budget.offline')}</p>}
      {loadErr && online && (
        <p className="error small">
          {loadErr}{' '}
          <button type="button" className="chip" onClick={() => void load()}>
            {t('budget.retry')}
          </button>
        </p>
      )}

      {question && !seed && (
        <div className="budget-question" role="status">
          <p>
            {question.amount !== null
              ? t(question.kind === 'saving' ? 'budget.askSaving' : 'budget.askExpense', {
                  text: question.item!.text,
                  amount: money(question.amount, i18n.language),
                  goal: goal?.name ?? '',
                  name: app.name,
                })
              : t('budget.askSavingNoAmount', { text: question.item!.text, goal: goal?.name ?? '' })}
          </p>
          <div className="budget-actions">
            <button type="button" className="btn small quiet" onClick={() => setQuestion(null)}>
              {t('budget.notNow')}
            </button>
            <button
              type="button"
              className="btn small primary"
              onClick={() => {
                setSeed(question);
                setQuestion(null);
              }}
            >
              {t('budget.review')}
            </button>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <ul className="budget-entries">
          {rows.map((r) =>
            r.entry ? (
              <li key={r.key} className={r.entry.deleted ? 'deleted' : undefined}>
                <a href={budgetUrl(app, '/', { month: r.entry.occurredOn.slice(0, 7), entry: r.entry.id })} className={`budget-entry ${r.entry.type}`}>
                  <span className="budget-amount">
                    {r.entry.type === 'income' ? '+' : '−'}
                    {money(r.entry.amount, i18n.language)}
                  </span>
                  <span className="budget-name">{r.entry.name}</span>
                  <span className="muted small">
                    {t(r.entry.type === 'income' ? 'budget.income' : 'budget.expense')} · {formatDate(r.entry.occurredOn, i18n.language)}
                  </span>
                  {r.entry.deleted && <span className="tag">{t('budget.deleted')}</span>}
                </a>
              </li>
            ) : (
              <li key={r.key} className={r.deposit!.deleted ? 'deleted' : undefined}>
                <a href={budgetUrl(app, '/savings')} className="budget-entry saving">
                  <span className="budget-amount">+{money(r.deposit!.amount, i18n.language)}</span>
                  <span className="budget-name">{t('budget.depositInto', { goal: r.deposit!.goalName })}</span>
                  <span className="muted small">
                    {t('budget.saving')} · {formatDate(r.deposit!.occurredOn, i18n.language)}
                  </span>
                  {r.deposit!.deleted && <span className="tag">{t('budget.deleted')}</span>}
                </a>
              </li>
            ),
          )}
        </ul>
      )}

      {seed && (
        <EntryForm
          key={seed.item?.id ?? 'note'}
          seed={seed}
          linkedGoalId={goal?.id}
          tickedTotal={seed.item ? null : tickedTotal}
          onCancel={() => setSeed(null)}
          onSend={async (kind, input, itemIds) => {
            await beforeSend();
            await syncNow();
            // The items it came from: the ticked one, or every item of a ticked total.
            const ids = seed.item ? [seed.item.id] : itemIds;
            const source = { note_id: noteId, ...(ids.length ? { item_ids: ids } : {}) };
            if (kind === 'saving') await api('POST', '/linked/deposits', { ...source, ...input });
            else await api('POST', '/linked/entries', { ...source, type: kind, ...input });
            setSeed(null);
            showToast(t('budget.saved', { name: app.name }), { kind: 'success' });
            await load();
          }}
        />
      )}
    </section>
  );
}

function EntryForm({
  seed,
  linkedGoalId,
  tickedTotal,
  onSend,
  onCancel,
}: {
  seed: Seed;
  linkedGoalId?: string;
  tickedTotal: { sum: number; count: number; ids: string[] } | null;
  onSend: (kind: Kind, input: Record<string, unknown>, itemIds: string[]) => Promise<void>;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [kind, setKind] = useState<Kind>(seed.kind);
  const [name, setName] = useState(seed.name);
  const [amount, setAmount] = useState(seed.amount ? amountToInput(seed.amount) : '');
  const [date, setDate] = useState(todayIso);
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [goalId, setGoalId] = useState(seed.goalId ?? '');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  /** Set while the amount is the ticked total, so those items are marked as recorded. */
  const [totalIds, setTotalIds] = useState<string[]>([]);

  // Goals are only needed once "savings" is picked.
  useEffect(() => {
    if (kind !== 'saving' || goals) return;
    api<{ goals: Goal[] }>('GET', '/linked/goals')
      .then((r) => {
        setGoals(r.goals);
        setGoalId((g) => g || linkedGoalId || r.goals[0]?.id || '');
      })
      .catch((e) => setError(errorText(e, t)));
  }, [kind, goals, linkedGoalId, t]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const satang = parseAmount(amount);
    const bad: Record<string, string> = {};
    if (kind !== 'saving' && !name.trim()) bad.name = t('budget.nameRequired');
    if (kind === 'saving' && !goalId) bad.goal_id = t('budget.goalRequired');
    if (satang === null) bad.amount = t('budget.amountInvalid');
    setFields(bad);
    if (Object.keys(bad).length) return;
    setPending(true);
    try {
      await onSend(
        kind,
        kind === 'saving'
          ? { goal_id: goalId, amount: satang, occurred_on: date }
          : { name: name.trim(), amount: satang, occurred_on: date },
        totalIds,
      );
    } catch (x) {
      if (x instanceof ApiError && Object.keys(x.fields).length) {
        setFields(Object.fromEntries(Object.keys(x.fields).map((k) => [k, t(k === 'amount' ? 'budget.amountInvalid' : 'budget.fieldInvalid')])));
      } else if (x instanceof ApiError && x.status === 404 && !x.fields.goal_id) setError(t('budget.notSynced'));
      else setError(errorText(x, t));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="budget-form" onSubmit={submit} noValidate>
      {seed.item && <p className="budget-source small">{t('budget.fromItem', { text: seed.item.text })}</p>}
      <div className="seg" role="radiogroup" aria-label={t('budget.type')}>
        {(['expense', 'income', 'saving'] as const).map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
            {t(`budget.${k}`)}
          </button>
        ))}
      </div>

      {kind === 'saving' && (
        <label className="field">
          <span>{t('budget.goal')}</span>
          {goals && goals.length === 0 ? (
            <small className="muted">{t('budget.noGoals')}</small>
          ) : (
            <select value={goalId} onChange={(e) => setGoalId(e.target.value)} disabled={!goals} aria-invalid={!!fields.goal_id}>
              {!goals && <option value="">…</option>}
              {goals?.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({money(g.saved, i18n.language)} / {money(g.targetAmount, i18n.language)})
                </option>
              ))}
            </select>
          )}
          {fields.goal_id && <small className="error">{fields.goal_id}</small>}
        </label>
      )}

      <div className="budget-grid">
        <label className="field">
          <span>{t('budget.amount')}</span>
          <input inputMode="decimal" autoComplete="off" placeholder="0.00" value={amount} onChange={(e) => {
              setAmount(e.target.value);
              setTotalIds([]);
            }} aria-invalid={!!fields.amount} />
          {fields.amount && <small className="error">{fields.amount}</small>}
        </label>
        <label className="field">
          <span>{t('budget.date')}</span>
          <input type="date" value={date} required onChange={(e) => setDate(e.target.value || todayIso())} />
        </label>
      </div>
      {tickedTotal && (
        <button type="button" className="chip budget-total" onClick={() => {
            setAmount(amountToInput(tickedTotal.sum));
            setTotalIds(tickedTotal.ids);
          }}>
          {t('budget.useTickedTotal', { amount: money(tickedTotal.sum, i18n.language), count: tickedTotal.count })}
        </button>
      )}

      {kind !== 'saving' && (
        <label className="field">
          <span>{t('budget.name')}</span>
          <input maxLength={100} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!fields.name} />
          {fields.name && <small className="error">{fields.name}</small>}
        </label>
      )}
      {error && <p className="error small">{error}</p>}
      <div className="budget-actions">
        <button type="button" className="btn quiet" onClick={onCancel}>
          {t('budget.cancel')}
        </button>
        <button className="btn primary" disabled={pending || (kind === 'saving' && goals?.length === 0)}>
          {pending ? t('budget.sending') : t('budget.save')}
        </button>
      </div>
    </form>
  );
}
