"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface NativeSpeechHandler {
  postMessage: (msg: { action: "start" | "stop"; lang?: string }) => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        nativeSpeech?: NativeSpeechHandler;
      };
    };
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

export type VoiceEngine = "native-macos" | "web-speech" | "none";

interface UseVoiceInputOptions {
  /** Current text in the input box before starting dictation */
  getCurrentText: () => string;
  /** Called continuously with the merged text (base + live transcript) */
  onTextChange: (nextText: string) => void;
  /** Optional language, defaults to zh-CN */
  lang?: string;
}

export function useVoiceInput({
  getCurrentText,
  onTextChange,
  lang = "zh-CN",
}: UseVoiceInputOptions) {
  const [engine, setEngine] = useState<VoiceEngine>("none");
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const baseTextRef = useRef("");
  const webRecRef = useRef<SpeechRecognitionLike | null>(null);
  const onTextChangeRef = useRef(onTextChange);
  const getCurrentTextRef = useRef(getCurrentText);

  useEffect(() => {
    onTextChangeRef.current = onTextChange;
    getCurrentTextRef.current = getCurrentText;
  }, [onTextChange, getCurrentText]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.webkit?.messageHandlers?.nativeSpeech) {
      setEngine("native-macos");
    } else if (window.SpeechRecognition || window.webkitSpeechRecognition) {
      setEngine("web-speech");
    } else {
      setEngine("none");
    }
  }, []);

  // Listen to native macOS SFSpeechRecognizer events
  useEffect(() => {
    if (engine !== "native-macos") return;
    const onNativeSpeech = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          listening?: boolean;
          text?: string;
          isFinal?: boolean;
          error?: string;
        }>
      ).detail;
      if (!detail) return;
      if (typeof detail.listening === "boolean") {
        setListening(detail.listening);
      }
      if (detail.error) {
        setError(detail.error);
        setListening(false);
        return;
      }
      if (typeof detail.text === "string" && detail.text.length > 0) {
        setError(null);
        const base = baseTextRef.current;
        const sep = base && !/[\s\n]$/.test(base) ? " " : "";
        onTextChangeRef.current(`${base}${sep}${detail.text}`);
      }
    };
    window.addEventListener("agent-bridge:speech", onNativeSpeech);
    return () => {
      window.removeEventListener("agent-bridge:speech", onNativeSpeech);
    };
  }, [engine]);

  const stop = useCallback(() => {
    if (engine === "native-macos") {
      try {
        window.webkit?.messageHandlers?.nativeSpeech?.postMessage({ action: "stop" });
      } catch {}
      setListening(false);
      return;
    }
    if (webRecRef.current) {
      try {
        webRecRef.current.stop();
      } catch {}
      webRecRef.current = null;
    }
    setListening(false);
  }, [engine]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (webRecRef.current) {
        try {
          webRecRef.current.abort();
        } catch {}
        webRecRef.current = null;
      }
    };
  }, []);

  const start = useCallback(() => {
    setError(null);
    baseTextRef.current = getCurrentTextRef.current();

    if (engine === "native-macos") {
      try {
        window.webkit?.messageHandlers?.nativeSpeech?.postMessage({
          action: "start",
          lang,
        });
      } catch {
        setError("无法调用 macOS 原生语音识别");
      }
      return;
    }

    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) {
      setError("当前浏览器不支持网页语音识别，可直接用系统听写或手机输入法语音");
      return;
    }

    // Plain HTTP on non-localhost LAN IP blocks Web Speech API in Chrome/Safari
    if (
      typeof window !== "undefined" &&
      !window.isSecureContext &&
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1"
    ) {
      setError("局域网 HTTP 下浏览器会拦截麦克风，请直接用手机键盘自带语音，或在 macOS App / HTTPS 下使用");
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = lang;
      rec.continuous = true;
      rec.interimResults = true;

      rec.onstart = () => {
        setListening(true);
        setError(null);
      };

      rec.onresult = (ev) => {
        let finalText = "";
        let interimText = "";
        for (let i = 0; i < ev.results.length; i++) {
          const r = ev.results[i];
          const t = r?.[0]?.transcript || "";
          if (r.isFinal) finalText += t;
          else interimText += t;
        }
        const combined = `${finalText}${interimText}`.trim();
        if (combined) {
          const base = baseTextRef.current;
          const sep = base && !/[\s\n]$/.test(base) ? " " : "";
          onTextChangeRef.current(`${base}${sep}${combined}`);
        }
      };

      rec.onerror = (ev) => {
        const code = ev?.error || "";
        if (code === "not-allowed" || code === "service-not-allowed") {
          setError("麦克风或语音识别权限被拒绝，请在浏览器地址栏允许权限");
        } else if (code === "no-speech") {
          setError("未检测到语音输入");
        } else if (code !== "aborted") {
          setError(`语音识别失败：${code}`);
        }
        setListening(false);
      };

      rec.onend = () => {
        setListening(false);
        webRecRef.current = null;
      };

      webRecRef.current = rec;
      rec.start();
    } catch {
      setError("启动语音识别失败，请检查麦克风权限");
      setListening(false);
    }
  }, [engine, lang]);

  const toggle = useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  const clearError = useCallback(() => setError(null), []);

  return {
    engine,
    supported: engine !== "none",
    listening,
    error,
    start,
    stop,
    toggle,
    clearError,
  };
}
