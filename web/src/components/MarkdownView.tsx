"use client";

import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { postJson, resolveImgSrc } from "@/lib/api";

interface MarkdownViewProps {
  text: string;
  raw?: boolean;
  onZoomImage?: (src: string) => void;
}

export const MarkdownView = React.memo(function MarkdownView({
  text,
  raw = false,
  onZoomImage,
}: MarkdownViewProps) {
  if (raw) {
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-[calc(var(--chat-font,14.5px)*0.88)] leading-relaxed text-[var(--ink-2)]">
        {text}
      </pre>
    );
  }

  return (
    <div className="md-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children, ...props }) => {
            const url = href || "";
            if (url.startsWith("file://") || url.startsWith("/Users/") || url.startsWith("/")) {
              return (
                <a
                  {...props}
                  href={url}
                  onClick={(e) => {
                    e.preventDefault();
                    if (typeof window !== "undefined") {
                      window.dispatchEvent(
                        new CustomEvent("agent-bridge:preview-file", { detail: { path: url } }),
                      );
                    } else {
                      postJson("/api/open-path", { path: url }).catch(() => {});
                    }
                  }}
                >
                  {children}
                </a>
              );
            }
            return (
              <a {...props} href={url} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          img: ({ src, alt }) => {
            const resolved = resolveImgSrc(typeof src === "string" ? src : "");
            if (!resolved) return null;
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={resolved}
                alt={alt || "image"}
                loading="lazy"
                onClick={() => onZoomImage?.(resolved)}
              />
            );
          },
        }}
      >
        {text || ""}
      </ReactMarkdown>
    </div>
  );
});
