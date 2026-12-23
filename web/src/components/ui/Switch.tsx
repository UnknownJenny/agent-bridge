"use client";

import React from "react";

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  accent?: boolean;
  ariaLabel?: string;
  label?: string;
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  accent = false,
  ariaLabel,
  label,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel || label}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-45 ${
        disabled ? "" : "cursor-pointer"
      } ${
        checked
          ? accent
            ? "bg-[var(--accent-ink)]"
            : "bg-[var(--charcoal)]"
          : "bg-[var(--border-strong)]"
      }`}
    >
      <span
        className={`pointer-events-none block h-5 w-5 rounded-full bg-[var(--bg-surface)] shadow-xs transition-transform duration-200 ${
          checked ? "translate-x-5" : "translate-x-0"
        }`}
      />
    </button>
  );
}
