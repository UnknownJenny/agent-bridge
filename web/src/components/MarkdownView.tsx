"use client";

import React, { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { postJson, resolveImgSrc } from "@/lib/api";

/**
 * Normalize LaTeX \[...\] and \(...\) delimiters to $$...$$ and $...$ outside
 * fenced/inline code blocks so both ChatGPT/Codex and Gemini math formats render.
 */
function normalizeLatexDelimiters(input: string): string {
  if (!input || (!input.includes("\\[") && !input.includes("\\("))) return input;
  const parts = input.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // preserve code blocks & inline code untouched
      return part
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, body) => `\n$$\n${String(body).trim()}\n$$\n`)
        .replace(/\\\((.+?)\\\)/g, (_, body) => `$${String(body).trim()}$`);
    })
    .join("");
}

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
  const normalized = useMemo(() => normalizeLatexDelimiters(text || ""), [text]);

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
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]}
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
        {normalized}
      </ReactMarkdown>
    </div>
  );
});
