import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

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
  const [mounted, setMounted] = useState(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setUriVisible(false);
    if (!notice) return;
    const id = window.setTimeout(() => onDismissRef.current(), 6000);
    return () => window.clearTimeout(id);
  }, [notice]);

  if (!notice || !mounted) return null;

  const isCommand = Boolean(
    notice.uri && !notice.uri.includes('://') && !notice.uri.startsWith('/')
  );

  const toast = (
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
              {uriVisible
                ? isCommand
                  ? 'Hide command'
                  : 'Hide URI'
                : isCommand
                  ? 'View command'
                  : 'View URI'}
            </button>
          )}
        </div>
      )}
      {notice.uri && uriVisible && <div className="fm-toast-uri">{notice.uri}</div>}
    </div>
  );

  return createPortal(toast, document.body);
}
