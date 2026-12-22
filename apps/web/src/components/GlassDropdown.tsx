import React, { useEffect, useId, useRef, useState } from 'react';

export interface GlassDropdownOption {
  id: string;
  label: string;
  count?: number;
  badge?: string;
}

interface SingleProps {
  multi?: false;
  label: string;
  value: string;
  options: GlassDropdownOption[];
  onChange: (value: string) => void;
  align?: 'left' | 'right';
}

interface MultiProps {
  multi: true;
  label: string;
  allLabel: string;
  values: string[];
  options: GlassDropdownOption[];
  onChange: (values: string[]) => void;
  align?: 'left' | 'right';
}

type GlassDropdownProps = SingleProps | MultiProps;

export default function GlassDropdown(props: GlassDropdownProps) {
  const { label, options, align = 'left' } = props;
  const [open, setOpen] = useState(false);
  const [focusIdx, setFocusIdx] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const onChangeRef = useRef(props.onChange);
  onChangeRef.current = props.onChange;
  const multi = Boolean(props.multi);
  const valuesRef = useRef<string[]>(props.multi ? props.values : []);
  valuesRef.current = props.multi ? props.values : [];

  useEffect(() => {
    setFocusIdx(open && options.length > 0 ? 0 : -1);
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (!wrapRef.current?.contains(document.activeElement)) {
        if (e.key === 'Escape') {
          setOpen(false);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown' && options.length > 0) {
        e.preventDefault();
        setFocusIdx((i) => (i + 1) % options.length);
      } else if (e.key === 'ArrowUp' && options.length > 0) {
        e.preventDefault();
        setFocusIdx((i) => (i <= 0 ? options.length - 1 : i - 1));
      } else if (e.key === 'Home' && options.length > 0) {
        e.preventDefault();
        setFocusIdx(0);
      } else if (e.key === 'End' && options.length > 0) {
        e.preventDefault();
        setFocusIdx(options.length - 1);
      } else if (
        (e.key === 'Enter' || e.key === ' ') &&
        document.activeElement === triggerRef.current &&
        focusIdx >= 0 &&
        options[focusIdx]
      ) {
        e.preventDefault();
        const id = options[focusIdx].id;
        if (multi) {
          const current = valuesRef.current;
          const exists = current.includes(id);
          const next = exists ? current.filter((v) => v !== id) : [...current, id];
          (onChangeRef.current as (v: string[]) => void)(next);
        } else {
          (onChangeRef.current as (v: string) => void)(id);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    }
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, focusIdx, options, multi]);

  function handleSelect(id: string) {
    if (props.multi) {
      const exists = props.values.includes(id);
      const next = exists ? props.values.filter((v) => v !== id) : [...props.values, id];
      props.onChange(next);
    } else {
      props.onChange(id);
      setOpen(false);
      triggerRef.current?.focus();
    }
  }

  let triggerLabel = label;
  let triggerCount: number | undefined = undefined;

  if (props.multi) {
    if (props.values.length === 0 || props.values.length === options.length) {
      triggerLabel = props.allLabel;
      const total = options.reduce((s, o) => s + (o.count ?? 0), 0);
      if (total > 0) triggerCount = total;
    } else if (props.values.length === 1) {
      const opt = options.find((o) => o.id === props.values[0]);
      triggerLabel = opt?.label ?? props.allLabel;
      triggerCount = opt?.count;
    } else {
      triggerLabel = `${props.values.length} ${label}`;
    }
  } else {
    const selected = options.find((o) => o.id === props.value) ?? options[0];
    triggerLabel = selected?.label ?? label;
    triggerCount = selected?.count;
  }

  const activeOptionId =
    open && focusIdx >= 0 && options[focusIdx] ? `${menuId}-opt-${focusIdx}` : undefined;

  return (
    <div
      className="fm-dd"
      ref={wrapRef}
      onBlur={(e) => {
        if (open && e.relatedTarget && !wrapRef.current?.contains(e.relatedTarget as Node)) {
          setOpen(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`fm-dd-trigger${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-activedescendant={activeOptionId}
        aria-label={`${label}: ${triggerLabel}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="fm-dd-trigger-text">
          <span>{triggerLabel}</span>
          {triggerCount !== undefined && <span className="fm-cat-count">{triggerCount}</span>}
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
        <div className={`fm-dd-menu${align === 'right' ? ' is-right' : ''}`}>
          {props.multi && (
            <div className="fm-dd-actions">
              <button
                type="button"
                className="fm-link-reset"
                onClick={() => props.onChange(options.map((o) => o.id))}
              >
                Select all
              </button>
              <button
                type="button"
                className="fm-link-reset"
                onClick={() => props.onChange([])}
              >
                Clear
              </button>
            </div>
          )}

          <div
            id={menuId}
            role="listbox"
            aria-multiselectable={props.multi ? true : undefined}
            aria-label={label}
          >
            {options.map((opt, idx) => {
              const isExplicitlyChecked = props.multi
                ? props.values.includes(opt.id)
                : opt.id === props.value;
              const isFocused = idx === focusIdx;
              return (
                <button
                  key={opt.id}
                  id={`${menuId}-opt-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isExplicitlyChecked}
                  className={`fm-dd-item${isExplicitlyChecked ? ' is-selected' : ''}${isFocused ? ' is-focused' : ''}`}
                  onMouseEnter={() => setFocusIdx(idx)}
                  onClick={() => handleSelect(opt.id)}
                >
                  <span className="fm-dd-check" aria-hidden="true">
                    {isExplicitlyChecked && (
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
                  {opt.badge && <span className="fm-dd-badge">{opt.badge}</span>}
                  {opt.count !== undefined && <span className="fm-dd-count">{opt.count}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
