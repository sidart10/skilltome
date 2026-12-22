import React, { useEffect, useState } from 'react';

export interface ToastNotice {
  message: string;
  sub?: string;
  uri?: string;
}

export default function ActionToast({
  notice,
  onDismiss,
}: {
  notice: ToastNotice | null;
  onDismiss: () => void;
}) {
  const [uriVisible, setUriVisible] = useState(false);

  useEffect(() => {
    setUriVisible(false);
    if (!notice) return;
    const id = window.setTimeout(() => onDismiss(), 6000);
    return () => window.clearTimeout(id);
  }, [notice, onDismiss]);

  if (!notice) return null;

  return (
    <div className="fm-toast" role="status" aria-live="polite">
      <div className="fm-toast-top">
        <span className="fm-toast-title">
          <span className="fm-toast-dot" aria-hidden="true" />
          <span>{notice.message}</span>
        </span>
        <button
          type="button"
          className="fm-btn-mini"
          aria-label="Dismiss notification"
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
      {(notice.sub || notice.uri) && (
        <div className="fm-toast-meta">
          <span>{notice.sub ?? ''}</span>
          {notice.uri && (
            <button
              type="button"
              className="fm-text-link"
              onClick={() => setUriVisible((v) => !v)}
            >
              {uriVisible ? 'Hide URI' : 'View URI'}
            </button>
          )}
        </div>
      )}
      {notice.uri && uriVisible && <div className="fm-toast-uri">{notice.uri}</div>}
    </div>
  );
}
