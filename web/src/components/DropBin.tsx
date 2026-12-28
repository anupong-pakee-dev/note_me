import { useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { closestCenter, pointerWithin, useDroppable, type CollisionDetection } from '@dnd-kit/core';

export const BIN_ID = 'drop:bin';

/**
 * Collision detection for a sortable list with a bin: the bin counts only while the pointer is
 * inside it. Call `reset` when a drag starts.
 */
export function useBinCollision(): { detect: CollisionDetection; reset: () => void } {
  // Something picked up where the bin appears must leave that strip first, or a small nudge would delete it.
  const armed = useRef(false);
  return useMemo(
    () => ({
      reset: () => {
        armed.current = false;
      },
      detect: (args) => {
        const bin = pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter((c) => c.id === BIN_ID) });
        if (!bin.length && args.droppableRects.has(BIN_ID)) armed.current = true;
        if (bin.length && armed.current) return bin;
        return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((c) => c.id !== BIN_ID) });
      },
    }),
    [],
  );
}

/** The strip along the bottom of the screen to drop something on to delete it. Shown while dragging. */
export function DropBin({ releaseLabel }: { releaseLabel: string }) {
  const { t } = useTranslation();
  const { setNodeRef, isOver } = useDroppable({ id: BIN_ID });
  // On the body: inside the note editor, "fixed" would be relative to the dialog.
  return createPortal(
    <div ref={setNodeRef} className={`drop-bin ${isOver ? 'over' : ''}`}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
      </svg>
      {isOver ? releaseLabel : t('bin.drag')}
    </div>,
    document.body,
  );
}
