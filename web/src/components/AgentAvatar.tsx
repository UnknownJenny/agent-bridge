"use client";

import React, { useState } from "react";
import { getAgentBrand } from "@/lib/agents";

interface AgentAvatarProps {
  agent: string;
  size?: "xs" | "sm" | "md";
  streaming?: boolean;
}

const SIZE_CLASS = {
  xs: "h-4 w-4 rounded-[5px] text-[9px]",
  sm: "h-6 w-6 rounded-lg text-[11px]",
  md: "h-8 w-8 rounded-[10px] text-[13px]",
};

export function AgentAvatar({ agent, size = "md", streaming = false }: AgentAvatarProps) {
  const brand = getAgentBrand(agent);
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      title={brand.name}
      className={`relative flex shrink-0 items-center justify-center overflow-hidden border border-[var(--border)] bg-white shadow-2xs ${SIZE_CLASS[size]}`}
    >
      {brand.avatar && !imgFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={brand.avatar}
          alt={brand.name}
          onError={() => setImgFailed(true)}
          className="h-full w-full object-contain p-[2px]"
        />
      ) : (
        <span className="font-bold text-[#161618]">{brand.fallbackGlyph}</span>
      )}
      {streaming && (
        <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 animate-pulse rounded-full border-2 border-[var(--bg-canvas)] bg-[var(--accent-ink)]" />
      )}
    </div>
  );
}
