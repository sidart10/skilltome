import React, { useEffect, useId, useRef, useState } from 'react';

export interface GlassDropdownOption {
  id: string;
  label: string;
  count?: number;
}

interface GlassDropdownProps {
  label: string;
  value: string;
  options: GlassDropdownOption[];
  onChange: (value: string) => void;
  align?: 'left' | 'right';
}

export default function GlassDropdown({
  label,
  value,
  options,
  onChange,
  align = 'left',
}: GlassDropdownProps) {
  const [open, setOpen] = useState(false);
  const [focusIdx, setFocusIdx] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const selected = options.find((o) => o.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusIdx((i) => (i + 1) % options.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusIdx((i) => (i <= 0 ? options.length - 1 : i - 1));
      } else if (e.key === 'Enter' && focusIdx >= 0 && options[focusIdx]) {
        e.preventDefault();
        onChange(options[focusIdx].id);
        setOpen(false);
      }
    }
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, focusIdx, options, onChange]);

  return (
    <div className="fm-dd" ref={wrapRef}>
      <button
        type="button"
        className={`fm-dd-trigger${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={label}
        onClick={() => {
          setOpen((v) => {
            if (!v) {
              const idx = options.findIndex((o) => o.id === value);
              setFocusIdx(idx >= 0 ? idx : 0);
            }
            return !v;
          });
        }}
      >
        <span className="fm-dd-trigger-text">
          <span>{selected?.label ?? label}</span>
          {selected?.count !== undefined && (
            <span className="fm-cat-count">{selected.count}</span>
          )}
        </span>
        <svg
          className={`fm-dd-chevron${open ? ' is-open' : ''}`}
          width="13"
          height="13"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.2 6.2L8 10l3.8-3.8" />
        </svg>
      </button>

      {open && (
        <div
          id={menuId}
          role="listbox"
          aria-label={label}
          className={`fm-dd-menu${align === 'right' ? ' is-right' : ''}`}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.id === value;
            const isFocused = idx === focusIdx;
            return (
              <button
                key={opt.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`fm-dd-item${isSelected ? ' is-selected' : ''}${isFocused ? ' is-focused' : ''}`}
                onMouseEnter={() => setFocusIdx(idx)}
                onClick={() => {
                  onChange(opt.id);
                  setOpen(false);
                }}
              >
                <span className="fm-dd-check" aria-hidden="true">
                  {isSelected && (
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M3.5 8.5l3 3 6-6.5" />
                    </svg>
                  )}
                </span>
                <span className="fm-dd-label">{opt.label}</span>
                {opt.count !== undefined && (
                  <span className="fm-dd-count">{opt.count}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
