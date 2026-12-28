"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Check, Copy, Folder, Globe, KeyRound, ShieldCheck, Stethoscope, Wifi, X } from "lucide-react";
import type { BridgeMode, BridgePeer, DoctorReport, RemoteInfo, TunnelStatus } from "@/lib/types";
import {
  fetchDoctor,
  fetchRemoteInfo,
  rotateTunnelToken,
  setKeepAwake,
  startPublicTunnel,
  stopPublicTunnel,
} from "@/lib/api";
import { AgentAvatar } from "./AgentAvatar";
import { Combobox, type ComboboxOption } from "./ui/Combobox";
import { Switch } from "./ui/Switch";

interface NewModalProps {
  open: boolean;
  initialTab?: "room" | "codex" | "antigravity";
  initialCwd?: string;
  initialProjectId?: string;
  defaultWorkspaceDir?: string;
  peers: BridgePeer[];
  modes: BridgeMode[];
  activeModeId: string;
  onClose: () => void;
  onCreateRoom: (payload: {
    title: string;
    cwd: string;
    firstSpeaker: "antigravity" | "codex";
    modeId: string;
    text: string;
  }) => Promise<void>;
  onCreateNative: (payload: {
    client: "codex" | "antigravity";
    cwd: string;
    projectId?: string;
    text: string;
  }) => Promise<void>;
}

export function NewSessionModal({
  open,
  initialTab = "room",
  initialCwd = "",
  initialProjectId = "",
  defaultWorkspaceDir = "",
  peers,
  modes,
  activeModeId,
  onClose,
  onCreateRoom,
  onCreateNative,
}: NewModalProps) {
  const [tab, setTab] = useState<"room" | "codex" | "antigravity">(initialTab);
  const [title, setTitle] = useState("");
  const [cwd, setCwd] = useState(initialCwd);
  const [firstSpeaker, setFirstSpeaker] = useState<"antigravity" | "codex">("antigravity");
  const [modeId, setModeId] = useState(activeModeId);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [doctorLoading, setDoctorLoading] = useState(false);

  const cwdOptions = useMemo<ComboboxOption[]>(() => {
    const dirs = Array.from(
      new Set(
        [defaultWorkspaceDir, ...peers.map((p) => p.cwd)].filter((x): x is string => Boolean(x)),
      ),
    );
    return dirs.map((dir) => {
      const base = dir.split("/").filter(Boolean).pop() || dir;
      const isDefault = Boolean(defaultWorkspaceDir && dir === defaultWorkspaceDir);
      return {
        value: dir,
        label: isDefault ? `${base}（默认工作目录）` : base,
        description: dir,
        icon: <Folder className="h-3.5 w-3.5 text-[var(--muted)]" />,
      };
    });
  }, [peers, defaultWorkspaceDir]);

  const speakerOptions = useMemo<ComboboxOption[]>(
    () => [
      {
        value: "antigravity",
        label: "Antigravity 先发言",
        description: "由 Agy 先发起首轮并交棒给 Codex",
        icon: <AgentAvatar agent="antigravity" size="xs" />,
      },
      {
        value: "codex",
        label: "Codex 先发言",
        description: "由 Codex 先发起首轮并交棒给 Agy",
        icon: <AgentAvatar agent="codex" size="xs" />,
      },
    ],
    [],
  );

  const modeOptions = useMemo<ComboboxOption[]>(
    () =>
      modes.map((m) => ({
        value: m.id,
        label: m.name,
        description: m.shortDesc || m.id,
        keywords: m.id,
      })),
    [modes],
  );

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setCwd(initialCwd || "");
      setModeId(activeModeId);
      setTitle("");
      setPrompt("");
      setErr(null);
      setDoctor(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, initialCwd]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const submit = async () => {
    setErr(null);
    setBusy(true);
    try {
      if (tab === "room") {
        await onCreateRoom({
          title: title.trim() || "双端畅聊室",
          cwd: cwd.trim(),
          firstSpeaker,
          modeId,
          text: prompt.trim(),
        });
      } else {
        await onCreateNative({
          client: tab,
          cwd: cwd.trim(),
          projectId: initialProjectId || undefined,
          text: prompt.trim(),
        });
      }
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runDoctor = async () => {
    setDoctorLoading(true);
    try {
      setDoctor(await fetchDoctor());
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDoctorLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[480px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[16px] font-bold text-[var(--ink)]">新建对话</h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-way Type Switch */}
        <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-[var(--bg-soft)] p-1">
          {(
            [
              ["room", "双端畅聊室"],
              ["codex", "Codex 原厂"],
              ["antigravity", "Agy 原厂"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`rounded-xl py-2 text-[12px] transition ${
                tab === k
                  ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                  : "text-[var(--ink-2)] hover:text-[var(--ink)]"
              }`}
            >
              {l}
            </button>
          ))}
        </div>

        {tab === "room" && (
          <div className="space-y-3">
            <div>
              <div className="mb-1.5 text-[12px] font-medium text-[var(--muted)]">房间名称</div>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：架构方案 PK"
                className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13.5px] text-[var(--ink)] outline-none transition focus:border-[var(--ink)] focus:bg-[var(--bg-surface)]"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Combobox
                label="首轮发言"
                value={firstSpeaker}
                onChange={(v) => setFirstSpeaker(v as "antigravity" | "codex")}
                options={speakerOptions}
                searchPlaceholder="搜索 Agent…"
              />
              <Combobox
                label="协作模式"
                value={modeId}
                onChange={setModeId}
                options={modeOptions}
                searchPlaceholder="搜索模式…"
              />
            </div>
          </div>
        )}

        <Combobox
          label="项目工作目录"
          value={cwd}
          onChange={setCwd}
          options={cwdOptions}
          allowCustomValue
          placeholder="选择或输入项目绝对路径…"
          searchPlaceholder="搜索项目名，或直接输入新路径…"
          emptyText="输入完整绝对路径并按 Enter 确认"
        />

        <div>
          <div className="mb-1.5 text-[12px] font-medium text-[var(--muted)]">首轮指令（可选）</div>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="输入第一句话，或留空先建空房间…"
            className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2.5 text-[13.5px] leading-relaxed text-[var(--ink)] outline-none transition focus:border-[var(--ink)] focus:bg-[var(--bg-surface)]"
          />
        </div>

        {doctor && (
          <div className="rounded-2xl bg-[var(--bg-sidebar)] p-3 text-[12px] space-y-1.5">
            {doctor.checks.map((c, i) => (
              <div key={i} className="flex items-center justify-between gap-2">
                <span className="text-[var(--ink)]">
                  {c.ok ? "✓" : "✕"} {c.name}
                </span>
                <span className="truncate text-[var(--muted)]">{c.detail}</span>
              </div>
            ))}
          </div>
        )}

        {err && <div className="text-[12px] text-[var(--danger)]">{err}</div>}

        <div className="flex items-center justify-between pt-1">
          {tab === "room" ? (
            <button
              type="button"
              disabled={doctorLoading}
              onClick={runDoctor}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border)] px-3.5 text-[12px] font-medium text-[var(--ink-2)] transition hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
            >
              <Stethoscope className="h-3.5 w-3.5" />
              {doctorLoading ? "检测中…" : "环境自检"}
            </button>
          ) : (
            <span />
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 rounded-full px-4 text-[13.5px] text-[var(--muted)] hover:text-[var(--ink)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={submit}
              className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13.5px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-85 disabled:opacity-40"
            >
              {busy ? "创建中…" : "创建"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface RemoteModalProps {
  open: boolean;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

export function RemoteQrModal({ open, onClose, onToast }: RemoteModalProps) {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [tab, setTab] = useState<"lan" | "public">("lan");
  const [keepAwake, setKeepAwakeState] = useState(false);
  const [keepAwakeSupported, setKeepAwakeSupported] = useState(true);
  const [keepAwakeBusy, setKeepAwakeBusy] = useState(false);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [tunnelErr, setTunnelErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setTunnelErr(null);
    fetchRemoteInfo()
      .then((data) => {
        setInfo(data);
        if (data.keepAwake) {
          setKeepAwakeState(Boolean(data.keepAwake.enabled));
          setKeepAwakeSupported(Boolean(data.keepAwake.supported));
        }
        if (data.tunnel) {
          setTunnel(data.tunnel);
          if (data.tunnel.status === "running") setTab("public");
        }
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const tunnelRunning = tunnel?.status === "running";

  const handleToggleKeepAwake = async (next: boolean) => {
    if (keepAwakeBusy) return;
    setKeepAwakeBusy(true);
    try {
      const st = await setKeepAwake(next);
      setKeepAwakeState(Boolean(st.enabled));
      onToast?.(st.enabled ? "已开启防休眠（熄屏不断联）" : "已关闭防休眠，恢复系统默认");
    } catch (e) {
      onToast?.(e instanceof Error ? e.message : "切换防休眠失败");
    } finally {
      setKeepAwakeBusy(false);
    }
  };

  const handleToggleTunnel = async (next: boolean) => {
    if (tunnelBusy) return;
    setTunnelBusy(true);
    setTunnelErr(null);
    try {
      if (next) {
        const st = await startPublicTunnel();
        setTunnel(st);
        onToast?.("公网加密隧道已开启");
      } else {
        const st = await stopPublicTunnel();
        setTunnel(st);
        onToast?.("公网隧道已关闭，旧链接已失效");
      }
    } catch (e) {
      setTunnelErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleRotate = async () => {
    if (tunnelBusy) return;
    setTunnelBusy(true);
    setTunnelErr(null);
    try {
      const st = await rotateTunnelToken();
      setTunnel(st);
      onToast?.("已重置 22 位公网口令，旧设备需重新扫码");
    } catch (e) {
      setTunnelErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTunnelBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="max-h-[88dvh] w-full max-w-[440px] overflow-y-auto rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-6 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[16px] font-bold text-[var(--ink)]">手机远程连接</h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)] hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Global Mac Anti-Sleep Toggle (shared by LAN Wi-Fi, VPN & Public Tunnel) */}
        {!err && keepAwakeSupported && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-4 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink)]">
                防止 Mac 自动休眠
              </div>
              <div className="text-[11.5px] text-[var(--muted)]">
                {keepAwake
                  ? "已开启 caffeinate · 屏幕可正常熄屏锁屏，后台保持不断联"
                  : "局域网 / 内网手机远程使用时建议开启，离开不断联"}
              </div>
            </div>
            <Switch
              checked={keepAwake}
              disabled={keepAwakeBusy}
              onChange={handleToggleKeepAwake}
              label="防止 Mac 自动休眠"
            />
          </div>
        )}

        {/* Clean Monochrome Segmented Tab: LAN vs Public Tunnel */}
        {!err && (
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[var(--bg-soft)] p-1">
            <button
              type="button"
              onClick={() => setTab("lan")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] transition ${
                tab === "lan"
                  ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                  : "text-[var(--muted)] hover:text-[var(--ink)]"
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              局域网 / Wi-Fi
            </button>
            <button
              type="button"
              onClick={() => setTab("public")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] transition ${
                tab === "public"
                  ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                  : "text-[var(--muted)] hover:text-[var(--ink)]"
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              跨网公网访问
              {tunnelRunning && (
                <span className="h-2 w-2 rounded-full bg-[var(--accent-ink)]" />
              )}
            </button>
          </div>
        )}

        {err && <div className="text-[13.5px] text-[var(--muted)]">{err}</div>}

        {/* TAB 1: LAN / Tailscale / VPN */}
        {info && tab === "lan" && (
          <div className="space-y-3">
            {info.urls.map((u) => (
              <div
                key={u.url}
                className={`flex flex-col items-center gap-2.5 rounded-2xl p-4 ${
                  u.recommended
                    ? "bg-[var(--accent-light)]"
                    : "border border-[var(--border)] bg-[var(--bg-sidebar)]"
                }`}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]">
                  <span>{u.label || "局域网"}</span>
                  <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[12px] font-normal text-[var(--muted)]">
                    {u.iface}
                  </span>
                </div>
                {u.qrDataUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={u.qrDataUrl}
                    alt="QR"
                    className="h-44 w-44 rounded-xl bg-white p-1.5"
                  />
                )}
                <div className="break-all text-center font-mono text-[12px] text-[var(--ink-2)]">
                  {u.url}
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(u.url).catch(() => {});
                    setCopiedUrl(u.url);
                    onToast?.("已复制直连链接");
                    setTimeout(() => setCopiedUrl(null), 1400);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3.5 text-[12px] font-medium text-[var(--ink)] shadow-xs"
                >
                  {copiedUrl === u.url ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedUrl === u.url ? "已复制" : "复制链接"}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* TAB 2: Cloudflare Quick Tunnel (5G / Any Network) */}
        {info && tab === "public" && (
          <div className="space-y-3">
            {/* Control Card */}
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-sidebar)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold text-[var(--ink)]">
                    Cloudflare 免费公网隧道
                  </div>
                  <div className="text-[12px] text-[var(--muted)]">
                    {tunnelBusy
                      ? tunnelRunning
                        ? "正在关闭隧道…"
                        : "正在建立加密通道（约 3~8 秒）…"
                      : tunnelRunning
                        ? "已连通 · 手机 5G 任意网络扫码即用"
                        : "手机免装 App，开启后临时生成 HTTPS 网址"}
                  </div>
                </div>
                <Switch
                  checked={tunnelRunning}
                  disabled={tunnelBusy || tunnel?.installed === false}
                  onChange={handleToggleTunnel}
                  label="开启 Cloudflare 公网隧道"
                />
              </div>

              {tunnel?.installed === false && (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-3 py-2.5 text-[12px] text-[var(--ink-2)] space-y-1">
                  <div>本机尚未安装 cloudflared，请先在终端运行：</div>
                  <code className="block font-mono text-[12px] text-[var(--ink)]">
                    brew install cloudflared
                  </code>
                </div>
              )}

              {(tunnelErr || tunnel?.error) && (
                <div className="text-[12px] text-[var(--danger)]">
                  {tunnelErr || tunnel?.error}
                </div>
              )}
            </div>

            {/* Active Public Tunnel QR Card */}
            {tunnelRunning && tunnel?.fullUrl && (
              <div className="flex flex-col items-center gap-3 rounded-2xl bg-[var(--accent-light)] p-4">
                <div className="flex flex-wrap items-center justify-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-ink)]" />
                  <span>公网 HTTPS 已就绪</span>
                  {tunnel.keepAwake && (
                    <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-normal text-[var(--muted)]">
                      防休眠中
                    </span>
                  )}
                </div>

                {tunnel.qrDataUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={tunnel.qrDataUrl}
                    alt="Public Tunnel QR"
                    className="h-44 w-44 rounded-xl bg-white p-1.5"
                  />
                )}

                <div className="w-full space-y-1 text-center">
                  <div className="break-all font-mono text-[11.5px] text-[var(--ink-2)]">
                    {tunnel.publicUrl}
                  </div>
                  <div className="text-[11px] text-[var(--muted)]">
                    22 位独立强口令（仅本次隧道有效，关闭即作废）
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      if (!tunnel.fullUrl) return;
                      await navigator.clipboard.writeText(tunnel.fullUrl).catch(() => {});
                      setCopiedUrl(tunnel.fullUrl);
                      onToast?.("已复制公网带口令链接");
                      setTimeout(() => setCopiedUrl(null), 1400);
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--charcoal)] px-3.5 text-[12px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-85"
                  >
                    {copiedUrl === tunnel.fullUrl ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedUrl === tunnel.fullUrl ? "已复制" : "复制公网链接"}
                  </button>

                  <button
                    type="button"
                    disabled={tunnelBusy}
                    onClick={handleRotate}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--ink)] shadow-xs transition hover:opacity-85 disabled:opacity-40"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    重置口令
                  </button>
                </div>
              </div>
            )}

            {/* Security Reminder */}
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-[var(--muted)]">
              安全机制：公网入口强制校验 128-bit 随机口令 + 单 IP 防爆破限流，且禁用本地管理接口。出门不用时建议随手关闭开关。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
