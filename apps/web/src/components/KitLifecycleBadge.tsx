import React from 'react';
import type { KitItemStatus } from '../lib/api';

export function lifecycleLabelForStatus(status: KitItemStatus['status']): string | null {
  switch (status) {
    case 'drift-hold':
      return 'Paused at last verified version';
    case 'quarantined':
      return 'Quarantined — review before using';
    case 'tombstoned':
      return 'Archived';
    case 'removed':
      return 'Removed';
    default:
      return null;
  }
}

export function KitLifecycleBadge({
  itemStatus,
  onSwap,
  swapping = false,
}: {
  itemStatus: KitItemStatus | null | undefined;
  onSwap?: (oldId: string, newId: string) => void;
  swapping?: boolean;
}) {
  if (!itemStatus || itemStatus.status === 'active') return null;

  const label = lifecycleLabelForStatus(itemStatus.status);
  if (!label) return null;

  const tone =
    itemStatus.status === 'quarantined'
      ? 'is-danger'
      : itemStatus.status === 'removed'
        ? 'is-muted'
        : 'is-warn';

  return (
    <div className="fm-lifecycle-wrap">
      <span className={`fm-lifecycle-badge ${tone}`}>{label}</span>
      {itemStatus.status === 'tombstoned' && itemStatus.supersededBy && onSwap && (
        <button
          type="button"
          className="fm-btn-mini"
          disabled={swapping}
          onClick={() => onSwap(itemStatus.id, itemStatus.supersededBy!)}
        >
          {swapping ? 'Swapping…' : `Swap to ${itemStatus.supersededBy}`}
        </button>
      )}
    </div>
  );
}

export default KitLifecycleBadge;
