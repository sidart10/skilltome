import React from 'react';
import type { CompatPill } from '../lib/install-actions';
import { PlatformLogo } from './PlatformLogo';

export interface HostedNoticeCardProps {
  badge: string;
  title?: string;
  message: string;
}

export function HostedNoticeCard({ badge, title, message }: HostedNoticeCardProps) {
  return (
    <div className="fm-scan-card">
      <div className="fm-scan-head">
        <div>
          <div className="fm-item-title">{title ?? badge}</div>
          <div className="fm-sheet-by">{message}</div>
        </div>
        <span className="fm-remote-badge">{badge}</span>
      </div>
    </div>
  );
}

export interface CompatGridProps {
  pills: CompatPill[];
}

export function CompatGrid({ pills }: CompatGridProps) {
  return (
    <div className="fm-compat-grid">
      {pills.map((pill) => (
        <div key={pill.key} className="fm-compat-card">
          <div className="fm-compat-logo">
            <PlatformLogo platform={pill.key} size={18} />
          </div>
          <div className="fm-compat-meta">
            <div className="fm-compat-name">{pill.label}</div>
            <div className="fm-compat-status">
              <span
                className={`fm-compat-dot${pill.state === 'native' ? ' is-native' : pill.state === 'adapted' ? ' is-adapted' : ''}`}
                aria-hidden="true"
              />
              <span>
                {pill.state === 'native'
                  ? 'Native'
                  : pill.state === 'adapted'
                    ? 'Adapted'
                    : 'Not supported'}
              </span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
