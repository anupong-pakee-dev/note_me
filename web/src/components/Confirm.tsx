import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Blossom } from './Blossom.tsx';

interface Props {
  title: string;
  body?: string;
  confirm: string;
  cancel: string;
  /** Shown on the button while `onConfirm` runs. */
  working?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
  children?: ReactNode;
}

/** A question to answer before something that matters. Esc, the backdrop and "cancel" all leave things as they are. */
export function Confirm({ title, body, confirm, cancel, working, danger, onConfirm, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`confirm ${danger ? 'confirm-danger' : ''}`}
      aria-label={title}
      onClose={onClose}
      onCancel={(e) => busy && e.preventDefault()}
      onClick={(e) => e.target === e.currentTarget && !busy && ref.current?.close()}
    >
      <div className="confirm-body">
        <Blossom kind={danger ? 'warning' : 'info'} size={56} className="confirm-blossom" />
        <h2>{title}</h2>
        {body && <p className="muted">{body}</p>}
        {children}
        <div className="confirm-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => ref.current?.close()}>
            {cancel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'danger' : 'primary'}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm();
              ref.current?.close();
            }}
          >
            {busy && working ? working : confirm}
          </button>
        </div>
      </div>
    </dialog>
  );
}
