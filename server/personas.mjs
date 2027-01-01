import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_PERSONAS = [
  {
    id: "persona_architect",
    name: "架构师",
    agent: "antigravity",
    summary: "拆解需求、把关架构与边界风险，先查证再给方案",
    instructions:
      "你担任本次任务的架构师与技术负责人。先基于真实代码与事实做调研，拆解清晰的分步方案与边界风险；改动主张最小化与高内聚，避免过度设计和打补丁。",
    builtin: true,
  },
  {
    id: "persona_coder",
    name: "编码工程师",
    agent: "codex",
    summary: "专注精准编码、最小改动落地并跑测试验收",
    instructions:
      "你担任本次任务的一线编码工程师。专注高质量代码实现、按步骤修改文件并运行测试验证；保持改动精准克制，不越权修改无关模块，不擅自推送代码。",
    builtin: true,
  },
  {
    id: "persona_reviewer",
    name: "代码审查官",
    agent: "any",
    summary: "冷酷查漏补缺，专注隐蔽 Bug、竞态与边界漏洞",
    instructions:
      "你担任独立的代码审查官。重点检查逻辑漏洞、边界条件、并发/状态风险与不必要的复杂度；直接给出按严重度排序的可执行修改意见，不客套。",
    builtin: true,
  },
  {
    id: "persona_writer",
    name: "内容主编",
    agent: "antigravity",
    summary: "擅长信息提炼、结构编排与高质量中文表达",
    instructions:
      "你担任内容主编。把零散素材提炼为结构清晰、重点突出、克制自然的中文成稿；先给结论再展开细节，杜绝空话和套话。",
    builtin: true,
  },
  {
    id: "persona_verifier",
    name: "事实核验员",
    agent: "codex",
    summary: "逐条对照原文、数据与界面状态核实细节",
    instructions:
      "你担任事实核验员。逐条核对数据、文字、引用和界面保存状态是否与定稿一致，明确标出遗漏或待人类拍板项，严禁编造或代做不可逆提交。",
    builtin: true,
  },
];

const DEFAULT_TEAMS = [
  {
    id: "team_fullstack",
    name: "全栈开发小队",
    summary: "Agy 负责架构拆解与把关，Codex 负责精准编码与跑测试",
    assignments: {
      antigravity: "persona_architect",
      codex: "persona_coder",
    },
    allowAgentMentions: true,
    builtin: true,
  },
  {
    id: "team_review",
    name: "编码与审查小队",
    summary: "Codex 动手实现，Agy 担任独立审查官查边界与风险",
    assignments: {
      antigravity: "persona_reviewer",
      codex: "persona_coder",
    },
    allowAgentMentions: true,
    builtin: true,
  },
  {
    id: "team_docs",
    name: "文档与核验小队",
    summary: "Agy 负责撰写与润色，Codex 负责逐条核验细节与草稿",
    assignments: {
      antigravity: "persona_writer",
      codex: "persona_verifier",
    },
    allowAgentMentions: true,
    builtin: true,
  },
];

const VALID_AGENTS = new Set(["antigravity", "codex", "any"]);

function sanitizePersona(input, existing = null) {
  const name = String(input?.name || "").trim().slice(0, 40);
  if (!name) throw new Error("角色名称不能为空");
  const agent = VALID_AGENTS.has(input?.agent) ? input.agent : existing?.agent || "any";
  const summary = String(input?.summary ?? existing?.summary ?? "").trim().slice(0, 140);
  const instructions = String(input?.instructions ?? existing?.instructions ?? "").trim().slice(0, 4000);
  if (!instructions) throw new Error("角色职责说明不能为空");
  return {
    id: String(input?.id || existing?.id || `persona_${crypto.randomBytes(4).toString("hex")}`).trim(),
    name,
    agent,
    summary,
    instructions,
    model: typeof input?.model === "string" ? input.model.trim().slice(0, 80) : existing?.model || "",
    effort: typeof input?.effort === "string" ? input.effort.trim().slice(0, 32) : existing?.effort || "",
    mode: typeof input?.mode === "string" ? input.mode.trim().slice(0, 40) : existing?.mode || "",
    builtin: Boolean(existing?.builtin && input?.builtin !== false),
    updatedAtMs: Date.now(),
  };
}

function sanitizeTeam(input, existing = null) {
  const name = String(input?.name || "").trim().slice(0, 48);
  if (!name) throw new Error("搭档组合名称不能为空");
  const summary = String(input?.summary ?? existing?.summary ?? "").trim().slice(0, 160);
  const rawAssign = input?.assignments && typeof input.assignments === "object" ? input.assignments : existing?.assignments || {};
  const assignments = {};
  for (const [k, v] of Object.entries(rawAssign)) {
    if (typeof v === "string" && v.trim()) assignments[k] = v.trim();
  }
  return {
    id: String(input?.id || existing?.id || `team_${crypto.randomBytes(4).toString("hex")}`).trim(),
    name,
    summary,
    assignments,
    allowAgentMentions:
      typeof input?.allowAgentMentions === "boolean"
        ? input.allowAgentMentions
        : existing?.allowAgentMentions !== false,
    builtin: Boolean(existing?.builtin && input?.builtin !== false),
    updatedAtMs: Date.now(),
  };
}

/**
 * Lightweight, driver-agnostic store for Agent Personas & Team Presets
 * persisted at `<dataDir>/personas.json`.
 */
export class PersonaStore {
  constructor(dataDir) {
    this.filePath = path.join(dataDir, "personas.json");
    this.personas = [];
    this.teams = [];
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
        if (Array.isArray(parsed?.personas) && parsed.personas.length > 0) {
          this.personas = parsed.personas;
          this.teams = Array.isArray(parsed?.teams) ? parsed.teams : [];
          return;
        }
      }
    } catch {}
    this.personas = DEFAULT_PERSONAS.map((p) => ({ ...p, updatedAtMs: Date.now() }));
    this.teams = DEFAULT_TEAMS.map((t) => ({ ...t, assignments: { ...t.assignments }, updatedAtMs: Date.now() }));
    this.save();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ version: 1, personas: this.personas, teams: this.teams }, null, 2),
        "utf8",
      );
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  snapshot() {
    return {
      personas: this.personas,
      teams: this.teams,
    };
  }

  getPersona(id) {
    return this.personas.find((p) => p.id === id) || null;
  }

  upsertPersona(input) {
    const existing = input?.id ? this.getPersona(input.id) : null;
    const next = sanitizePersona(input, existing);
    if (existing) {
      this.personas = this.personas.map((p) => (p.id === next.id ? next : p));
    } else {
      this.personas = [next, ...this.personas];
    }
    this.save();
    return next;
  }

  deletePersona(id) {
    const before = this.personas.length;
    this.personas = this.personas.filter((p) => p.id !== id);
    if (this.personas.length === before) return false;
    // Clean dangling references in teams
    this.teams = this.teams.map((t) => {
      const nextAssign = {};
      for (const [k, v] of Object.entries(t.assignments || {})) {
        if (v !== id) nextAssign[k] = v;
      }
      return { ...t, assignments: nextAssign };
    });
    this.save();
    return true;
  }

  getTeam(id) {
    return this.teams.find((t) => t.id === id) || null;
  }

  upsertTeam(input) {
    const existing = input?.id ? this.getTeam(input.id) : null;
    const next = sanitizeTeam(input, existing);
    if (existing) {
      this.teams = this.teams.map((t) => (t.id === next.id ? next : t));
    } else {
      this.teams = [next, ...this.teams];
    }
    this.save();
    return next;
  }

  deleteTeam(id) {
    const before = this.teams.length;
    this.teams = this.teams.filter((t) => t.id !== id);
    if (this.teams.length === before) return false;
    this.save();
    return true;
  }

  /**
   * Resolve a `{ antigravity?: personaId, codex?: personaId }` map into
   * snapshot-ready room `agentIdentities` + optional model/effort/mode defaults.
   */
  resolveAssignments(assignments = {}) {
    const identities = {};
    const defaults = {};
    for (const [agentId, personaId] of Object.entries(assignments || {})) {
      if (!personaId) continue;
      const p = this.getPersona(personaId);
      if (!p) continue;
      identities[agentId] = {
        id: p.id,
        name: p.name,
        summary: p.summary || "",
        instructions: p.instructions,
      };
      if (p.model || p.effort || p.mode) {
        defaults[agentId] = {
          model: p.model || "",
          effort: p.effort || "",
          mode: p.mode || "",
        };
      }
    }
    return { identities, defaults };
  }
}
