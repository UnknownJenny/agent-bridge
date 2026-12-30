import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");

const KNOWN_AGY_COMMAND_DESCS = {
  compact: "压缩上下文，摘要历史释放窗口",
  plan: "先做详细规划再动手执行",
  goal: "持续推进直到彻底达成目标",
  "grill-me": "通过交互提问对齐设计决策",
  boost: "深度思考与严谨多角度验证",
  browser: "调用内置浏览器执行网页任务",
  schedule: "设置定时任务或一次性提醒",
  teamwork: "多 Agent 协同处理大型项目",
  learn: "将本次经验持久化为规则/技能",
};

const FALLBACK_AGY_COMMANDS = Object.entries(KNOWN_AGY_COMMAND_DESCS).map(
  ([name, description]) => ({ name, description }),
);

const CODEX_SLASH_COMMANDS = [
  { name: "compact", description: "原生压缩当前 Codex 会话上下文，释放窗口" },
];

const FALLBACK_AGY_CATALOG = {
  defaultModel: "gemini-4-neon",
  defaultEffort: "high",
  defaultMode: "default",
  models: [
    { value: "gemini-4-neon", name: "Gemini 4 Neon", contextWindow: 1048576 },
    { value: "gemini-4-carbon", name: "Gemini 4 Carbon", contextWindow: 1048576 },
    { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", contextWindow: 1048576 },
    { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", contextWindow: 1048576 },
    { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", contextWindow: 1048576 },
    { value: "claude-opus-5-5", name: "Claude Opus 5.5", contextWindow: 200000 },
    { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", contextWindow: 200000 },
  ],
  efforts: [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
    { value: "xhigh", name: "Extra" },
  ],
  modes: [
    { value: "default", name: "Default", description: "按权限设置询问" },
    { value: "accept-edits", name: "Accept edits", description: "自动接受文件修改" },
    { value: "auto", name: "Auto", description: "自动执行安全操作" },
    { value: "plan", name: "Plan", description: "先规划再执行" },
    {
      value: "dangerously-skip-permissions",
      name: "Skip permissions",
      description: "跳过工具审批提示（需空闲切换）",
    },
  ],
  slashCommands: FALLBACK_AGY_COMMANDS,
};

let liveAgyCatalog = { ...FALLBACK_AGY_CATALOG };

/**
 * Update cached Antigravity model/tier/mode catalog whenever `agy acp` returns
 * fresh `configOptions` from `session/new` or `config_option_update`.
 */
export function updateAgyCatalogFromConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return;
  const next = { ...liveAgyCatalog };
  for (const opt of configOptions) {
    if (!opt || !Array.isArray(opt.options)) continue;
    if (opt.id === "model") {
      next.models = opt.options.map((o) => ({
        value: o.value,
        name: o.name || o.value,
        contextWindow: /claude/i.test(o.value) ? 200000 : 1048576,
      }));
      if (opt.currentValue) next.defaultModel = opt.currentValue;
    } else if (opt.id === "thought_level") {
      next.efforts = opt.options.map((o) => ({
        value: o.value,
        name: o.name || o.value,
      }));
      if (opt.currentValue) next.defaultEffort = opt.currentValue;
    } else if (opt.id === "mode") {
      const modes = opt.options.map((o) => ({
        value: o.value,
        name: o.name || o.value,
        description: o.description || "",
      }));
      if (!modes.some((m) => m.value === "dangerously-skip-permissions")) {
        modes.push({
          value: "dangerously-skip-permissions",
          name: "Skip permissions",
          description: "跳过工具审批提示（需空闲切换）",
        });
      }
      next.modes = modes;
      if (opt.currentValue) next.defaultMode = opt.currentValue;
    }
  }
  liveAgyCatalog = next;
}

/**
 * Update cached Antigravity slash commands whenever `agy acp` sends
 * `available_commands_update`.
 */
export function updateAgySlashCommands(availableCommands) {
  if (!Array.isArray(availableCommands) || availableCommands.length === 0) return;
  const seen = new Set();
  const normalized = [];
  for (const item of availableCommands) {
    const name = String(item?.name || "").replace(/^\/+/, "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    normalized.push({
      name,
      description:
        KNOWN_AGY_COMMAND_DESCS[name] ||
        String(item?.description || "").trim() ||
        `/${name}`,
    });
  }
  if (normalized.length > 0) {
    // Keep /compact pinned at the top for quick access
    normalized.sort((a, b) => (a.name === "compact" ? -1 : b.name === "compact" ? 1 : 0));
    liveAgyCatalog = { ...liveAgyCatalog, slashCommands: normalized };
  }
}

function readCodexDefaultsFromToml() {
  const tomlPath = path.join(CODEX_HOME, "config.toml");
  const defaults = {
    model: "gpt-6.1-sol",
    effort: "medium",
    mode: "danger-full-access",
  };
  try {
    if (!fs.existsSync(tomlPath)) return defaults;
    const raw = fs.readFileSync(tomlPath, "utf8");
    const mModel = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
    if (mModel?.[1]) defaults.model = mModel[1];
    const mEffort = raw.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m);
    if (mEffort?.[1]) defaults.effort = mEffort[1];
    const mSandbox = raw.match(/^\s*sandbox_mode\s*=\s*["']([^"']+)["']/m);
    if (mSandbox?.[1]) defaults.mode = mSandbox[1];
  } catch {}
  return defaults;
}

const CODEX_MODES = [
  { value: "read-only", name: "只读分析", description: "只读不写文件" },
  { value: "workspace-write", name: "工作区可写", description: "仅限项目内修改" },
  { value: "danger-full-access", name: "完全权限", description: "放开沙箱与网络" },
  { value: "plan", name: "Plan 规划", description: "只读调研出计划" },
];

const EFFORT_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
};

let codexCatalogCache = { at: 0, value: null };

export function getCodexCatalog() {
  if (codexCatalogCache.value && Date.now() - codexCatalogCache.at < 30000) {
    return codexCatalogCache.value;
  }
  const defaults = readCodexDefaultsFromToml();
  const cachePath = path.join(CODEX_HOME, "models_cache.json");
  let models = [];
  try {
    if (fs.existsSync(cachePath)) {
      const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      const list = Array.isArray(parsed?.models) ? parsed.models : [];
      models = list
        .filter((m) => m && m.slug && m.visibility !== "hide")
        .slice(0, 16)
        .map((m) => ({
          value: m.slug,
          name: m.display_name || m.slug,
          contextWindow: Number(m.context_window || 272000),
          efforts: Array.isArray(m.supported_reasoning_levels)
            ? m.supported_reasoning_levels.map((r) => r.effort).filter(Boolean)
            : ["low", "medium", "high", "xhigh"],
        }));
    }
  } catch {}

  if (models.length === 0) {
    models = [
      {
        value: defaults.model,
        name: defaults.model,
        contextWindow: 500000,
        efforts: ["low", "medium", "high", "xhigh"],
      },
    ];
  }

  const allEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"];
  const catalog = {
    defaultModel: defaults.model,
    defaultEffort: defaults.effort,
    defaultMode: defaults.mode,
    models,
    efforts: allEfforts.map((v) => ({ value: v, name: EFFORT_LABELS[v] || v })),
    modes: CODEX_MODES,
    slashCommands: CODEX_SLASH_COMMANDS,
  };
  codexCatalogCache = { at: Date.now(), value: catalog };
  return catalog;
}

export function getCodexContextWindow(modelSlug) {
  const cat = getCodexCatalog();
  const hit = cat.models.find((m) => m.value === modelSlug);
  return hit?.contextWindow || 500000;
}

export function getModelCatalog() {
  return {
    antigravity: liveAgyCatalog,
    codex: getCodexCatalog(),
  };
}
