"use client";

import React, { useMemo, useState } from "react";
import {
  Copy,
  Folder,
  Pencil,
  Play,
  Plus,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type {
  AgentPersona,
  BridgePeer,
  ModelCatalog,
  TeamPreset,
} from "@/lib/types";
import {
  deletePersonaApi,
  deleteTeamApi,
  postJson,
  savePersonaApi,
  saveTeamApi,
} from "@/lib/api";
import { AgentAvatar } from "./AgentAvatar";
import { Combobox, type ComboboxOption } from "./ui/Combobox";

interface StudioViewProps {
  personas: AgentPersona[];
  teams: TeamPreset[];
  peers: BridgePeer[];
  defaultWorkspaceDir?: string;
  modelCatalog?: ModelCatalog;
  onRefresh: () => Promise<void> | void;
  onRoomLaunched: (roomId: string) => void;
  onToast: (msg: string) => void;
}

type AgentFilter = "all" | "antigravity" | "codex" | "any";

export function StudioView({
  personas,
  teams,
  peers,
  defaultWorkspaceDir,
  modelCatalog,
  onRefresh,
  onRoomLaunched,
  onToast,
}: StudioViewProps) {
  const [filter, setFilter] = useState<AgentFilter>("all");
  const [editingPersona, setEditingPersona] = useState<Partial<AgentPersona> | null>(null);
  const [editingTeam, setEditingTeam] = useState<Partial<TeamPreset> | null>(null);
  const [launching, setLaunching] = useState<{
    kind: "team" | "persona";
    title: string;
    teamId?: string;
    personaAssignments?: Record<string, string>;
    firstSpeaker: "antigravity" | "codex";
    allowAgentMentions: boolean;
  } | null>(null);

  const [launchTitle, setLaunchTitle] = useState("");
  const [launchCwd, setLaunchCwd] = useState("");
  const [launchPrompt, setLaunchPrompt] = useState("");
  const [launchBusy, setLaunchBusy] = useState(false);

  const personaMap = useMemo(() => {
    const map = new Map<string, AgentPersona>();
    for (const p of personas) map.set(p.id, p);
    return map;
  }, [personas]);

  const cwdOptions = useMemo<ComboboxOption[]>(() => {
    const dirs = Array.from(
      new Set([
        ...(defaultWorkspaceDir ? [defaultWorkspaceDir] : []),
        ...peers.map((p) => p.cwd).filter((x): x is string => Boolean(x)),
      ]),
    );
    return dirs.map((dir) => {
      const base = dir.split("/").filter(Boolean).pop() || dir;
      const isDef = Boolean(defaultWorkspaceDir && dir === defaultWorkspaceDir);
      return {
        value: dir,
        label: isDef ? `${base}（默认工作目录）` : base,
        description: dir,
        icon: <Folder className="h-3.5 w-3.5 text-[var(--muted)]" />,
      };
    });
  }, [peers, defaultWorkspaceDir]);

  const filteredPersonas = useMemo(() => {
    if (filter === "all") return personas;
    return personas.filter((p) => p.agent === filter);
  }, [personas, filter]);

  const openTeamLaunch = (team: TeamPreset) => {
    setLaunchTitle("");
    setLaunchCwd(cwdOptions[0]?.value || "");
    setLaunchPrompt("");
    setLaunching({
      kind: "team",
      title: team.name,
      teamId: team.id,
      firstSpeaker: team.assignments?.antigravity ? "antigravity" : "codex",
      allowAgentMentions: team.allowAgentMentions !== false,
    });
  };

  const openPersonaLaunch = (p: AgentPersona) => {
    const speaker: "antigravity" | "codex" = p.agent === "codex" ? "codex" : "antigravity";
    setLaunchTitle("");
    setLaunchCwd(cwdOptions[0]?.value || "");
    setLaunchPrompt("");
    setLaunching({
      kind: "persona",
      title: p.name,
      personaAssignments: { [speaker]: p.id },
      firstSpeaker: speaker,
      allowAgentMentions: false,
    });
  };

  const submitLaunch = async () => {
    if (!launching || launchBusy) return;
    setLaunchBusy(true);
    try {
      const res = await postJson<{ room?: { id: string } }>("/api/rooms", {
        title: launchTitle.trim(),
        cwd: launchCwd.trim(),
        firstSpeaker: launching.firstSpeaker,
        allowAgentMentions: launching.allowAgentMentions,
        ...(launching.teamId ? { teamId: launching.teamId } : {}),
        ...(launching.personaAssignments ? { personaAssignments: launching.personaAssignments } : {}),
        text: launchPrompt.trim(),
      });
      await onRefresh();
      if (res.room?.id) {
        onToast(`已按「${launching.title}」开启新对话`);
        setLaunching(null);
        onRoomLaunched(res.room.id);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : "开启对话失败");
    } finally {
      setLaunchBusy(false);
    }
  };

  const handleDeletePersona = async (p: AgentPersona) => {
    try {
      await deletePersonaApi(p.id);
      await onRefresh();
      onToast(`已删除角色「${p.name}」`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "删除失败");
    }
  };

  const handleDeleteTeam = async (t: TeamPreset) => {
    try {
      await deleteTeamApi(t.id);
      await onRefresh();
      onToast(`已删除搭档组合「${t.name}」`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "删除失败");
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Minimal Header */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-4 md:px-10">
        <div className="min-w-0">
          <h1 className="text-[17px] font-bold tracking-[-0.015em] text-[var(--ink)]">工作台</h1>
          <p className="mt-0.5 truncate text-[12.5px] text-[var(--muted)]">
            为 Antigravity 与 Codex 分别配置预设身份、职责边界与常用搭档组合
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setEditingTeam({
                name: "",
                summary: "",
                assignments: { antigravity: "", codex: "" },
                allowAgentMentions: true,
              })
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--ink)] transition hover:border-[var(--border-strong)]"
          >
            <Users className="h-3.5 w-3.5 text-[var(--muted)]" />
            <span>新建搭档</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setEditingPersona({
                name: "",
                agent: "antigravity",
                summary: "",
                instructions: "",
                model: "",
                effort: "",
              })
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--charcoal)] px-3.5 text-[12px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建角色</span>
          </button>
        </div>
      </header>

      {/* Main Studio Content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 md:px-10">
        <div className="mx-auto max-w-[1040px] space-y-8">
          {/* Section 1: Dual-Agent Team Presets */}
          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[13.5px] font-bold text-[var(--ink)]">常用搭档组合</h2>
              <span className="text-[11.5px] text-[var(--muted)]">
                点卡片即可带上双方预设身份直接开新对话
              </span>
            </div>

            {teams.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border)] py-10 text-center text-[12.5px] text-[var(--muted)]">
                暂无搭档组合，点右上角「新建搭档」将两个角色配成一对
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {teams.map((t) => {
                  const agyP = t.assignments?.antigravity
                    ? personaMap.get(t.assignments.antigravity)
                    : null;
                  const cdxP = t.assignments?.codex ? personaMap.get(t.assignments.codex) : null;
                  return (
                    <div
                      key={t.id}
                      className="group flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 transition hover:border-[var(--border-strong)]"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-[14px] font-bold text-[var(--ink)]">
                              {t.name}
                            </div>
                            {t.summary && (
                              <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                                {t.summary}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={() => setEditingTeam(t)}
                              title="编辑搭档"
                              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteTeam(t)}
                              title="删除搭档"
                              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-[11.5px] text-[var(--ink-2)]">
                            <AgentAvatar agent="antigravity" size="xs" />
                            <span>{agyP ? agyP.name : "默认"}</span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-[11.5px] text-[var(--ink-2)]">
                            <AgentAvatar agent="codex" size="xs" />
                            <span>{cdxP ? cdxP.name : "默认"}</span>
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => openTeamLaunch(t)}
                        className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-soft)] text-[12px] font-semibold text-[var(--ink)] transition hover:bg-[var(--charcoal)] hover:text-[var(--charcoal-fg)]"
                      >
                        <Play className="h-3 w-3" />
                        <span>用这套身份开新对话</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 2: Agent Personas Library */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[13.5px] font-bold text-[var(--ink)]">
                Agent 身份卡（{personas.length}）
              </h2>
              <div className="inline-flex rounded-full bg-[var(--bg-soft)] p-0.5 text-[11.5px]">
                {(
                  [
                    ["all", "全部"],
                    ["antigravity", "Antigravity"],
                    ["codex", "Codex"],
                    ["any", "通用"],
                  ] as [AgentFilter, string][]
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setFilter(k)}
                    className={`rounded-full px-2.5 py-1 transition ${
                      filter === k
                        ? "bg-[var(--bg-surface)] font-semibold text-[var(--ink)] shadow-2xs"
                        : "text-[var(--muted)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filteredPersonas.map((p) => (
                <div
                  key={p.id}
                  className="group flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 transition hover:border-[var(--border-strong)]"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {p.agent === "any" ? (
                          <span className="inline-flex -space-x-1">
                            <AgentAvatar agent="antigravity" size="xs" />
                            <AgentAvatar agent="codex" size="xs" />
                          </span>
                        ) : (
                          <AgentAvatar agent={p.agent} size="sm" />
                        )}
                        <span className="truncate text-[14px] font-bold text-[var(--ink)]">
                          {p.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => setEditingPersona(p)}
                          title="编辑角色"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setEditingPersona({
                              ...p,
                              id: undefined,
                              name: `${p.name} 副本`,
                              builtin: false,
                            })
                          }
                          title="复制为新角色"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)]"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeletePersona(p)}
                          title="删除角色"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <p className="line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                      {p.summary || p.instructions}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted)]">
                      <span className="rounded-md bg-[var(--bg-sidebar)] px-2 py-0.5">
                        {p.agent === "antigravity"
                          ? "Antigravity 专属"
                          : p.agent === "codex"
                            ? "Codex 专属"
                            : "双端通用"}
                      </span>
                      {p.model && (
                        <span className="truncate rounded-md bg-[var(--bg-sidebar)] px-2 py-0.5 font-mono">
                          {p.model}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--border)]/70 pt-2.5">
                    <button
                      type="button"
                      onClick={() => setEditingPersona(p)}
                      className="text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--ink)]"
                    >
                      编辑职责
                    </button>
                    <button
                      type="button"
                      onClick={() => openPersonaLaunch(p)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] transition hover:border-[var(--border-strong)]"
                    >
                      <Play className="h-3 w-3" />
                      单开对话
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Modal 1: Create / Edit Persona */}
      {editingPersona && (
        <PersonaEditorModal
          initial={editingPersona}
          modelCatalog={modelCatalog}
          onClose={() => setEditingPersona(null)}
          onSaved={async () => {
            await onRefresh();
            setEditingPersona(null);
          }}
          onToast={onToast}
        />
      )}

      {/* Modal 2: Create / Edit Team Preset */}
      {editingTeam && (
        <TeamEditorModal
          initial={editingTeam}
          personas={personas}
          onClose={() => setEditingTeam(null)}
          onSaved={async () => {
            await onRefresh();
            setEditingTeam(null);
          }}
          onToast={onToast}
        />
      )}

      {/* Modal 3: Quick-Launch Room with Team / Persona */}
      {launching && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
          onClick={() => setLaunching(null)}
        >
          <div
            className="w-full max-w-[480px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-bold text-[var(--ink)]">
                用「{launching.title}」开启新对话
              </h3>
              <button
                type="button"
                onClick={() => setLaunching(null)}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">对话标题（可选）</div>
                <input
                  type="text"
                  value={launchTitle}
                  onChange={(e) => setLaunchTitle(e.target.value)}
                  placeholder="留空则按首条消息自动命名…"
                  className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                />
              </div>

              <Combobox
                label="项目工作目录"
                value={launchCwd}
                onChange={setLaunchCwd}
                options={cwdOptions}
                allowCustomValue
                placeholder="选择或输入项目绝对路径…"
                searchPlaceholder="搜索项目名或输入路径…"
              />

              <div>
                <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">首条任务（可选）</div>
                <textarea
                  rows={3}
                  value={launchPrompt}
                  onChange={(e) => setLaunchPrompt(e.target.value)}
                  placeholder="直接输入需求，或留空先进入对话再说…"
                  className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
              <button
                type="button"
                onClick={() => setLaunching(null)}
                className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={launchBusy}
                onClick={() => void submitLaunch()}
                className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
              >
                {launchBusy ? "创建中…" : "立即开启"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Persona Editor Modal                                                        */
/* -------------------------------------------------------------------------- */
function PersonaEditorModal({
  initial,
  modelCatalog,
  onClose,
  onSaved,
  onToast,
}: {
  initial: Partial<AgentPersona>;
  modelCatalog?: ModelCatalog;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [name, setName] = useState(initial.name || "");
  const [agent, setAgent] = useState<"antigravity" | "codex" | "any">(initial.agent || "antigravity");
  const [summary, setSummary] = useState(initial.summary || "");
  const [instructions, setInstructions] = useState(initial.instructions || "");
  const [model, setModel] = useState(initial.model || "");
  const [saving, setSaving] = useState(false);

  const modelOptions =
    agent === "codex"
      ? modelCatalog?.codex?.models || []
      : agent === "antigravity"
        ? modelCatalog?.antigravity?.models || []
        : [];

  const handleSave = async () => {
    if (!name.trim() || !instructions.trim()) {
      onToast("请填写角色名称和职责说明");
      return;
    }
    setSaving(true);
    try {
      await savePersonaApi({
        ...(initial.id ? { id: initial.id } : {}),
        name: name.trim(),
        agent,
        summary: summary.trim(),
        instructions: instructions.trim(),
        model: model.trim(),
      });
      onToast(`已保存角色「${name.trim()}」`);
      await onSaved();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "保存角色失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[520px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-bold text-[var(--ink)]">
            {initial.id ? "编辑角色身份" : "新建角色身份"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">角色名称</div>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：架构师 / 前端评审…"
                className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
              />
            </div>

            <div>
              <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">适用 Agent</div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-soft)] p-1 text-[11.5px]">
                {(
                  [
                    ["antigravity", "Agy"],
                    ["codex", "Codex"],
                    ["any", "通用"],
                  ] as const
                ).map(([k, l]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setAgent(k);
                      setModel("");
                    }}
                    className={`rounded-lg py-1.5 transition ${
                      agent === k
                        ? "bg-[var(--charcoal)] font-semibold text-[var(--charcoal-fg)]"
                        : "text-[var(--ink-2)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">一句话简介（卡片展示）</div>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="例如：拆解需求、把关架构与边界风险"
              className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>

          <div>
            <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">
              职责与边界（会注入给该 Agent）
            </div>
            <textarea
              rows={5}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="描述这个身份擅长做什么、输出风格、严禁越界做什么…"
              className="w-full resize-y rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>

          {modelOptions.length > 0 && (
            <div>
              <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">
                推荐默认模型（可选）
              </div>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
              >
                <option value="">不限定，沿用房间默认</option>
                {modelOptions.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.name || m.value}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving || !name.trim() || !instructions.trim()}
            onClick={() => void handleSave()}
            className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
          >
            {saving ? "保存中…" : "保存角色"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Team Preset Editor Modal                                                    */
/* -------------------------------------------------------------------------- */
function TeamEditorModal({
  initial,
  personas,
  onClose,
  onSaved,
  onToast,
}: {
  initial: Partial<TeamPreset>;
  personas: AgentPersona[];
  onClose: () => void;
  onSaved: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [name, setName] = useState(initial.name || "");
  const [summary, setSummary] = useState(initial.summary || "");
  const [agyRole, setAgyRole] = useState(initial.assignments?.antigravity || "");
  const [cdxRole, setCdxRole] = useState(initial.assignments?.codex || "");
  const [allowRelay, setAllowRelay] = useState(initial.allowAgentMentions !== false);
  const [saving, setSaving] = useState(false);

  const agyCandidates = personas.filter((p) => p.agent === "antigravity" || p.agent === "any");
  const cdxCandidates = personas.filter((p) => p.agent === "codex" || p.agent === "any");

  const handleSave = async () => {
    if (!name.trim()) {
      onToast("请填写搭档组合名称");
      return;
    }
    setSaving(true);
    try {
      await saveTeamApi({
        ...(initial.id ? { id: initial.id } : {}),
        name: name.trim(),
        summary: summary.trim(),
        assignments: {
          ...(agyRole ? { antigravity: agyRole } : {}),
          ...(cdxRole ? { codex: cdxRole } : {}),
        },
        allowAgentMentions: allowRelay,
      });
      onToast(`已保存搭档组合「${name.trim()}」`);
      await onSaved();
    } catch (e) {
      onToast(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[480px] rounded-3xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-5 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[15px] font-bold text-[var(--ink)]">
            {initial.id ? "编辑搭档组合" : "新建搭档组合"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-soft)] text-[var(--ink-2)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">组合名称</div>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：全栈开发小队 / 周报打磨小队…"
              className="h-10 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[13px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>

          <div>
            <div className="mb-1 text-[12px] font-medium text-[var(--muted)]">简短说明</div>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="例如：Agy 负责架构拆解，Codex 负责精准编码与测试"
              className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted)]">
                <AgentAvatar agent="antigravity" size="xs" />
                Antigravity 担任
              </div>
              <select
                value={agyRole}
                onChange={(e) => setAgyRole(e.target.value)}
                className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
              >
                <option value="">不设特定身份</option>
                {agyCandidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted)]">
                <AgentAvatar agent="codex" size="xs" />
                Codex 担任
              </div>
              <select
                value={cdxRole}
                onChange={(e) => setCdxRole(e.target.value)}
                className="h-9 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--ink)]"
              >
                <option value="">不设特定身份</option>
                {cdxCandidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--bg-sidebar)] px-3 py-2 text-[12.5px]">
            <span className="text-[var(--ink)]">默认允许互 @ 自动接力</span>
            <input
              type="checkbox"
              checked={allowRelay}
              onChange={(e) => setAllowRelay(e.target.checked)}
              className="h-4 w-4 accent-[var(--charcoal)]"
            />
          </label>
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-[13px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving || !name.trim()}
            onClick={() => void handleSave()}
            className="h-9 rounded-full bg-[var(--charcoal)] px-5 text-[13px] font-semibold text-[var(--charcoal-fg)] transition hover:opacity-90 disabled:opacity-40"
          >
            {saving ? "保存中…" : "保存组合"}
          </button>
        </div>
      </div>
    </div>
  );
}
