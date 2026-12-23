import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MODES_DIR = path.resolve(__dirname, "../modes");

/**
 * Parse a lightweight markdown mode file with --- frontmatter ---.
 */
function parseModeFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const fallbackId = path.basename(filePath, ".md");
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);

  const meta = {};
  let body = raw.trim();

  if (match) {
    const frontmatter = match[1];
    body = match[2].trim();
    for (const line of frontmatter.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (val === "true") val = true;
      else if (val === "false") val = false;
      else if (/^\d+$/.test(val)) val = Number(val);
      meta[key] = val;
    }
  }

  return {
    id: String(meta.id || fallbackId),
    name: String(meta.name || fallbackId),
    shortDesc: String(meta.shortDesc || ""),
    requireApproval: Boolean(meta.requireApproval ?? false),
    maxAutoTurns: Number(meta.maxAutoTurns || 8),
    instructions: body,
    filePath,
  };
}

/**
 * Dynamically load all collaboration modes from modes/*.md.
 * Users can add or edit .md files without restarting the server.
 */
export function loadModes() {
  if (!fs.existsSync(MODES_DIR)) return [];
  const files = fs
    .readdirSync(MODES_DIR)
    .filter((f) => f.endsWith(".md"))
    .sort();

  const order = ["free", "delegate", "review", "split", "debate"];
  const modes = files.map((f) => parseModeFile(path.join(MODES_DIR, f)));
  modes.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    if (ia === -1 && ib === -1) return a.id.localeCompare(b.id);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  return modes;
}

export function getMode(modeId) {
  const modes = loadModes();
  return modes.find((m) => m.id === modeId) || modes[0] || {
    id: "free",
    name: "自由协作",
    shortDesc: "",
    requireApproval: false,
    maxAutoTurns: 10,
    instructions: "",
  };
}
