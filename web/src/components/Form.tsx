import { useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon.tsx';

type Problem = 'required' | 'accept' | 'email' | 'tooShort' | 'invalid';
interface Found {
  el: HTMLInputElement;
  problem: Problem;
}

function check(el: HTMLInputElement): Problem | null {
  if (!el.willValidate) return null;
  if (el.validity.valueMissing) return el.type === 'checkbox' ? 'accept' : 'required';
  if (el.validity.typeMismatch && el.type === 'email') return 'email';
  if (el.minLength > 0 && el.value && el.value.length < el.minLength) return 'tooShort';
  return el.validity.valid ? null : 'invalid';
}

/**
 * A form that explains what is missing in the app's own words, below each field,
 * instead of the browser's pop-up. Fields keep their usual rules (`required`,
 * `minLength`, `type="email"`) and sit in a `.field` or `.check` label.
 */
export function Form({ className, onSubmit, children }: { className?: string; onSubmit: (e: FormEvent) => void; children: ReactNode }) {
  const { t } = useTranslation();
  const [found, setFound] = useState<Found[]>([]);

  function submit(e: FormEvent<HTMLFormElement>) {
    const inputs = [...e.currentTarget.elements].filter((x): x is HTMLInputElement => x instanceof HTMLInputElement);
    const now: Found[] = [];
    for (const el of inputs) {
      const problem = check(el);
      if (problem) now.push({ el, problem });
      if (problem) el.setAttribute('aria-invalid', 'true');
      else el.removeAttribute('aria-invalid');
    }
    setFound(now);
    if (now.length) {
      e.preventDefault();
      now[0]!.el.focus();
      return;
    }
    onSubmit(e);
  }

  /** A message goes away as soon as its field is right. */
  function recheck() {
    if (!found.length) return;
    const left: Found[] = [];
    for (const { el } of found) {
      const problem = el.isConnected ? check(el) : null;
      if (problem) left.push({ el, problem });
      else el.removeAttribute('aria-invalid');
    }
    setFound(left);
  }

  return (
    <form className={className} onSubmit={submit} onInput={recheck} noValidate>
      {children}
      {found.map(({ el, problem }, i) => {
        const label = el.closest('.field, .check');
        return (
          label &&
          createPortal(
            <small className="field-error" role={i === 0 ? 'alert' : undefined}>
              <Icon name="warn" size={15} /> {t(`form.${problem}`, { min: el.minLength })}
            </small>,
            label,
            `${i}-${problem}`,
          )
        );
      })}
    </form>
  );
}
