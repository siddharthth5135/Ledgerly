"use client";

import { ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";

export const input =
  "h-10 w-full rounded-lg border border-[var(--line)] bg-white px-3 text-sm text-[var(--ink)] outline-none transition placeholder:text-slate-400 focus:border-[var(--brand)] focus:ring-2 focus:ring-[var(--brand-soft)] disabled:bg-slate-50 disabled:text-slate-500";

export function Button({
  children,
  variant = "secondary",
  size = "md",
  className = "",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost"; size?: "sm" | "md" }) {
  const v = {
    primary: "bg-[var(--brand)] text-white hover:bg-[var(--brand-deep)] shadow-sm",
    secondary: "border border-[var(--line)] bg-white text-[var(--ink)] hover:border-[var(--line-strong)] hover:bg-slate-50",
    danger: "border border-red-200 bg-white text-red-700 hover:bg-red-50",
    ghost: "text-[var(--brand)] hover:bg-[var(--brand-soft)]",
  }[variant];
  const s = size === "sm" ? "h-8 px-3 text-xs" : "h-10 px-4 text-sm";
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${v} ${s} ${className}`}
    >
      {children}
    </button>
  );
}

export function Field({
  label,
  required,
  hint,
  children,
  className = "",
}: {
  label: string;
  required?: boolean;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-semibold text-slate-600">
        {label}
        {required && <span className="ml-0.5 text-red-600">*</span>}
      </span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-[var(--muted)]">{hint}</span>}
    </label>
  );
}

export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="border-t border-[var(--line)] pt-5 first:border-0 first:pt-0">
      <h3 className="text-sm font-semibold text-[var(--ink)]">{title}</h3>
      {description && <p className="mt-0.5 text-xs text-[var(--muted)]">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Drawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = "max-w-2xl",
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`flex h-full w-full ${width} flex-col bg-white shadow-2xl animate-fade`}>
        <header className="flex items-start justify-between gap-4 border-b border-[var(--line)] px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--ink)]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-[var(--muted)]">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-xl leading-none text-slate-500 hover:bg-slate-100">
            ×
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--line)] bg-slate-50 px-6 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function Dialog({ open, title, children, onClose, actions }: { open: boolean; title: string; children: ReactNode; onClose: () => void; actions: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="mt-2 text-sm text-[var(--muted)]">{children}</div>
        <div className="mt-5 flex justify-end gap-2">{actions}</div>
      </div>
    </div>
  );
}

const TONES: Record<string, string> = {
  gray: "bg-slate-100 text-slate-700 ring-slate-200",
  blue: "bg-blue-50 text-blue-800 ring-blue-200",
  green: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  amber: "bg-amber-50 text-amber-800 ring-amber-200",
  red: "bg-red-50 text-red-700 ring-red-200",
};

export function Badge({ tone = "gray", children }: { tone?: keyof typeof TONES | string; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${TONES[tone] || TONES.gray}`}>{children}</span>;
}

export function Alert({ tone, children, onClose }: { tone: "error" | "success" | "info" | "warn"; children: ReactNode; onClose?: () => void }) {
  const t = {
    error: "border-red-200 bg-red-50 text-red-800",
    success: "border-emerald-200 bg-emerald-50 text-emerald-900",
    info: "border-blue-200 bg-blue-50 text-blue-900",
    warn: "border-amber-200 bg-amber-50 text-amber-900",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm ${t}`}>
      <div className="min-w-0">{children}</div>
      {onClose && (
        <button type="button" aria-label="Dismiss" onClick={onClose} className="shrink-0 text-base leading-none opacity-60 hover:opacity-100">
          ×
        </button>
      )}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--brand-soft)] text-lg text-[var(--brand)]">+</div>
      <p className="font-semibold text-[var(--ink)]">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-[var(--muted)]">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Table({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-[var(--line)] bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{head}</thead>
        <tbody className="divide-y divide-[var(--line)]">{children}</tbody>
      </table>
    </div>
  );
}

export type ComboOption = { value: string; label: string; hint?: string };

/**
 * Searchable select. The value is always one of the options; typed text only filters.
 * With onCreate, a last row offers to add what was typed (Zoho's "+ New …").
 */
export function Combobox({
  value,
  options,
  onChange,
  placeholder = "Select",
  onCreate,
  createLabel = (q: string) => `+ Add “${q}”`,
  invalid,
  disabled,
  ariaLabel,
}: {
  value: string;
  options: ComboOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  onCreate?: (query: string) => void | Promise<void>;
  createLabel?: (q: string) => string;
  invalid?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const listId = useId();
  const selected = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? options.filter((o) => `${o.label} ${o.hint || ""}`.toLowerCase().includes(needle)) : options;
  }, [q, options]);
  const exact = options.some((o) => o.label.toLowerCase() === q.trim().toLowerCase());
  const canCreate = Boolean(onCreate && q.trim() && !exact);
  const rows = shown.length + (canCreate ? 1 : 0);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) {
        setOpen(false);
        setQ("");
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  async function pick(i: number) {
    if (i < shown.length) onChange(shown[i].value);
    else if (canCreate) await onCreate?.(q.trim());
    setOpen(false);
    setQ("");
  }

  return (
    <div ref={box} className="relative">
      <input
        ref={field}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        disabled={disabled}
        value={open ? q : selected?.label || ""}
        placeholder={selected?.label || placeholder}
        onPointerDown={() => {
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(rows - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && open) {
            e.preventDefault();
            if (rows) void pick(active);
          } else if (e.key === "Escape") {
            setOpen(false);
            setQ("");
          } else if (e.key === "Tab") {
            setOpen(false);
            setQ("");
          }
        }}
        className={`${input} pr-8 ${invalid ? "border-red-400 bg-red-50/40" : ""}`}
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-slate-400">▼</span>
      {open && (
        <ul id={listId} role="listbox" className="absolute z-[70] mt-1 max-h-64 w-full min-w-[14rem] overflow-y-auto rounded-lg border border-[var(--line)] bg-white py-1 shadow-xl">
          {shown.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              onMouseDown={(e) => {
                e.preventDefault();
                void pick(i);
              }}
              onMouseEnter={() => setActive(i)}
              className={`cursor-pointer px-3 py-2 text-sm ${i === active ? "bg-[var(--brand-soft)]" : ""} ${o.value === value ? "font-semibold text-[var(--brand)]" : ""}`}
            >
              <div>{o.label}</div>
              {o.hint && <div className="text-[11px] text-[var(--muted)]">{o.hint}</div>}
            </li>
          ))}
          {!shown.length && !canCreate && <li className="px-3 py-2 text-sm text-[var(--muted)]">No match</li>}
          {canCreate && (
            <li
              role="option"
              aria-selected={false}
              onMouseDown={(e) => {
                e.preventDefault();
                void pick(shown.length);
              }}
              onMouseEnter={() => setActive(shown.length)}
              className={`cursor-pointer border-t border-[var(--line)] px-3 py-2 text-sm font-semibold text-[var(--brand)] ${active === shown.length ? "bg-[var(--brand-soft)]" : ""}`}
            >
              {createLabel(q.trim())}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: string; count?: number }[]; active: string; onChange: (id: string) => void }) {
  return (
    <nav className="-mb-px flex gap-1 overflow-x-auto border-b border-[var(--line)]" aria-label="Sections">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onChange(t.id)}
          aria-current={active === t.id ? "page" : undefined}
          className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-semibold transition ${
            active === t.id ? "border-[var(--brand)] text-[var(--brand)]" : "border-transparent text-slate-500 hover:text-[var(--ink)]"
          }`}
        >
          {t.label}
          {t.count ? <span className="ml-1.5 rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] text-red-700">{t.count}</span> : null}
        </button>
      ))}
    </nav>
  );
}

export function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "red" | "green" }) {
  return (
    <div className="surface-card px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "red" ? "text-red-700" : tone === "green" ? "text-emerald-700" : "text-[var(--ink)]"}`}>{value}</p>
      {note && <p className="mt-0.5 text-[11px] text-[var(--muted)]">{note}</p>}
    </div>
  );
}

/** Shrink a photo in the browser so an item picture stays small. */
export async function imageToDataUrl(file: File, max = 480): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}
