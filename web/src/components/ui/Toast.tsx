"use client";

import React from "react";
import { Check } from "lucide-react";

interface ToastProps {
  message: string | null;
}

export function Toast({ message }: ToastProps) {
  if (!message) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[60] flex justify-center px-4">
      <div className="inline-flex items-center gap-2 rounded-full bg-[var(--charcoal)] px-4 py-2 text-[13.5px] font-medium text-[var(--charcoal-fg)] shadow-xl">
        <Check className="h-3.5 w-3.5 shrink-0" />
        <span>{message}</span>
      </div>
    </div>
  );
}
