"use client";

import React, { useEffect, useRef, useState } from "react";

interface PromptDialogProps {
  open: boolean;
  title: string;
  initialValue: string;
  placeholder?: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}

export function PromptDialog({
  open,
  title,
  initialValue,
  placeholder = "输入新名称…",
  confirmLabel = "保存",
  onCancel,
  onConfirm,
}: PromptDialogProps) {
  const [val, setVal] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const wasOpenRef = useRef(false);
  const pointerDownOnBackdropRef = useRef(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  // Only reset input value & focus when dialog transitions closed -> open
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setVal(initialValue);
      const t = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
      wasOpenRef.current = true;
      return () => clearTimeout(t);
    }
    if (!open) {
      wasOpenRef.current = false;
    }
  }, [open, initialValue]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.stopPropagation();
        onCancelRef.current();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!open) return null;

  const submit = () => {
    const clean = val.trim();
    if (!clean) return;
    onConfirm(clean);
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pointerDownOnBackdropRef.current) {
          onCancel();
        }
        pointerDownOnBackdropRef.current = false;
      }}
    >
      <div
        className="w-full max-w-[380px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl space-y-4"
        onMouseDown={() => {
          pointerDownOnBackdropRef.current = false;
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-[16px] font-bold text-[var(--ink)]">{title}</div>
        <input
          ref={inputRef}
          type="text"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder}
          className="h-10 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-sidebar)] px-3 text-[13.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)] focus:bg-[var(--bg-surface)]"
        />
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="h-9 rounded-full px-4 text-[13.5px] text-[var(--muted)] transition hover:text-[var(--ink)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!val.trim()}
            onClick={submit}
            className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13.5px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-85 disabled:opacity-40"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
