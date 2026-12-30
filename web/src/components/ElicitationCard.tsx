"use client";

import React, { useState } from "react";
import { HelpCircle, Check, X } from "lucide-react";
import type { PendingElicitation } from "@/lib/types";
import { respondElicitation } from "@/lib/api";

interface ElicitationCardProps {
  item: PendingElicitation;
  onResolved: () => void;
  onToast?: (msg: string) => void;
}

export function ElicitationCard({ item, onResolved, onToast }: ElicitationCardProps) {
  const props = item.requestedSchema?.properties || {};
  const requiredSet = new Set(item.requestedSchema?.required || []);
  const entries = Object.entries(props);

  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const init: Record<string, unknown> = {};
    for (const [k, def] of entries) {
      if (def.default !== undefined) init[k] = def.default;
      else if (def.type === "array") init[k] = [];
      else if (def.type === "boolean") init[k] = false;
      else init[k] = "";
    }
    return init;
  });
  const [submitting, setSubmitting] = useState(false);

  const getChoices = (def: (typeof props)[string]) => {
    if (Array.isArray(def.oneOf) && def.oneOf.length > 0) {
      return def.oneOf.map((o) => ({ value: String(o.const), label: o.title || String(o.const) }));
    }
    if (Array.isArray(def.enum) && def.enum.length > 0) {
      return def.enum.map((v, i) => ({
        value: String(v),
        label: def.enumNames?.[i] || String(v),
      }));
    }
    if (def.type === "array" && def.items) {
      if (Array.isArray(def.items.oneOf)) {
        return def.items.oneOf.map((o) => ({
          value: String(o.const),
          label: o.title || String(o.const),
        }));
      }
      if (Array.isArray(def.items.enum)) {
        return def.items.enum.map((v) => ({ value: String(v), label: String(v) }));
      }
    }
    return null;
  };

  const handleSubmit = async (action: "accept" | "cancel") => {
    setSubmitting(true);
    try {
      await respondElicitation(item.id, action, action === "accept" ? values : undefined);
      onToast?.(action === "accept" ? "已提交回答" : "已取消提问");
      onResolved();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto my-3 max-w-[760px] rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 shadow-sm">
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink)]">
          <HelpCircle className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
              Antigravity 交互提问
            </div>
            <p className="mt-1 whitespace-pre-wrap text-[13.5px] font-medium leading-relaxed text-[var(--ink)]">
              {item.message}
            </p>
          </div>

          {entries.length > 0 && (
            <div className="space-y-3">
              {entries.map(([key, def]) => {
                const label = def.title || key;
                const choices = getChoices(def);
                const isMulti = def.type === "array";
                const isBool = def.type === "boolean";
                return (
                  <div key={key} className="space-y-1.5">
                    <div className="text-[12px] font-medium text-[var(--ink-2)]">
                      {label}
                      {requiredSet.has(key) && <span className="ml-1 text-[var(--danger)]">*</span>}
                    </div>
                    {def.description && (
                      <div className="text-[11.5px] text-[var(--muted)]">{def.description}</div>
                    )}

                    {choices && !isMulti && (
                      <div className="flex flex-wrap gap-1.5">
                        {choices.map((c) => {
                          const selected = values[key] === c.value;
                          return (
                            <button
                              key={c.value}
                              type="button"
                              onClick={() => setValues((prev) => ({ ...prev, [key]: c.value }))}
                              className={`rounded-xl border px-3 py-1.5 text-[12px] transition ${
                                selected
                                  ? "border-[var(--charcoal)] bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                                  : "border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                              }`}
                            >
                              {c.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {choices && isMulti && (
                      <div className="flex flex-wrap gap-1.5">
                        {choices.map((c) => {
                          const arr = Array.isArray(values[key]) ? (values[key] as string[]) : [];
                          const selected = arr.includes(c.value);
                          return (
                            <button
                              key={c.value}
                              type="button"
                              onClick={() => {
                                const next = selected
                                  ? arr.filter((x) => x !== c.value)
                                  : [...arr, c.value];
                                setValues((prev) => ({ ...prev, [key]: next }));
                              }}
                              className={`rounded-xl border px-3 py-1.5 text-[12px] transition ${
                                selected
                                  ? "border-[var(--charcoal)] bg-[var(--charcoal)] text-[var(--charcoal-fg)]"
                                  : "border-[var(--border)] bg-[var(--bg-sidebar)] text-[var(--ink)] hover:bg-[var(--bg-soft)]"
                              }`}
                            >
                              {selected ? "✓ " : ""}
                              {c.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {!choices && isBool && (
                      <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--ink)]">
                        <input
                          type="checkbox"
                          checked={Boolean(values[key])}
                          onChange={(e) =>
                            setValues((prev) => ({ ...prev, [key]: e.target.checked }))
                          }
                        />
                        确认
                      </label>
                    )}

                    {!choices && !isBool && (
                      <input
                        type="text"
                        value={String(values[key] ?? "")}
                        onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
                        placeholder="输入回答…"
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink-2)]"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit("accept")}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--charcoal)] px-4 py-1.5 text-[12px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              提交回答
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit("cancel")}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[12px] text-[var(--ink-2)] transition hover:bg-[var(--bg-soft)] disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              跳过 / 取消
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
