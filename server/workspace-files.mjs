import fs from "node:fs";
import path from "node:path";

const MAX_ENTRIES_PER_DIR = 400;
const MAX_PREVIEW_BYTES = 512 * 1024;

const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "out",
  ".turbo",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  ".DS_Store",
]);

function resolveWorkspaceRoot(cwd) {
  const clean = String(cwd || "").trim();
  if (!clean || !fs.existsSync(clean)) return null;
  const real = fs.realpathSync(clean);
  if (!fs.statSync(real).isDirectory()) return null;
  return real;
}

/**
 * Validate a workspace-relative path stays strictly inside `root` (blocks traversal & escaping symlinks).
 */
function resolveSafeWorkspacePath(root, rawRelPath = "") {
  const clean = String(rawRelPath || "").replace(/\\/g, "/").trim().replace(/^\/+/, "");
  if (clean.includes("\0")) throw new Error("无效的路径");
  const normalized = clean ? path.posix.normalize(clean) : "";
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new Error("拒绝访问工作区目录之外的路径");
  }
  const abs = normalized && normalized !== "." ? path.resolve(root, normalized) : root;
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error("路径越界");
  }
  if (!fs.existsSync(abs)) {
    throw new Error("文件或目录不存在");
  }
  const real = fs.realpathSync(abs);
  if (real !== root && !real.startsWith(root + path.sep)) {
    throw new Error("拒绝跟随指向工作区外部的符号链接");
  }
  return {
    relPath: normalized === "." ? "" : normalized,
    absPath: real,
  };
}

/**
 * Lazy-list one directory level inside `cwd` (directories first, then files).
 */
export function listWorkspaceDir(cwd, relDir = "", { showHidden = false } = {}) {
  const root = resolveWorkspaceRoot(cwd);
  if (!root) {
    return { ok: false, error: "工作区目录不存在" };
  }
  const { relPath, absPath } = resolveSafeWorkspacePath(root, relDir);
  if (!fs.statSync(absPath).isDirectory()) {
    return { ok: false, error: "目标不是目录" };
  }

  let dirents;
  try {
    dirents = fs.readdirSync(absPath, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: `读取目录失败: ${err?.message || err}` };
  }

  const entries = [];
  for (const d of dirents) {
    const name = d.name;
    if (!showHidden) {
      if (name === ".DS_Store") continue;
      if (DEFAULT_IGNORED_DIRS.has(name)) continue;
      if (name.startsWith(".") && name !== ".env.example" && name !== ".gitignore") continue;
    }
    const childRel = relPath ? `${relPath}/${name}` : name;
    const childAbs = path.join(absPath, name);
    let isDir = d.isDirectory();
    let size = 0;
    try {
      const st = fs.statSync(childAbs);
      isDir = st.isDirectory();
      if (!isDir) size = st.size;
    } catch {
      continue;
    }
    entries.push({ name, path: childRel, isDir, size });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });

  const truncated = entries.length > MAX_ENTRIES_PER_DIR;
  return {
    ok: true,
    root,
    dir: relPath,
    entries: truncated ? entries.slice(0, MAX_ENTRIES_PER_DIR) : entries,
    truncated,
  };
}

/**
 * Safely read a workspace file for inline IDE preview (capped at 512 KB, binary-guarded).
 */
export function readWorkspaceFile(cwd, relPath) {
  const root = resolveWorkspaceRoot(cwd);
  if (!root) {
    return { ok: false, error: "工作区目录不存在" };
  }
  if (!relPath) {
    return { ok: false, error: "path is required" };
  }
  const { relPath: safeRel, absPath } = resolveSafeWorkspacePath(root, relPath);
  const st = fs.statSync(absPath);
  if (st.isDirectory()) {
    return { ok: false, error: "目标是一个目录，无法作为文件预览" };
  }

  const ext = path.extname(absPath).toLowerCase();
  const isImage = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ico"].includes(ext);
  const readBytes = Math.min(st.size, MAX_PREVIEW_BYTES);
  const buf = Buffer.alloc(readBytes);
  if (readBytes > 0) {
    const fd = fs.openSync(absPath, "r");
    try {
      fs.readSync(fd, buf, 0, readBytes, 0);
    } finally {
      fs.closeSync(fd);
    }
  }

  const probeLen = Math.min(readBytes, 8192);
  const isBinary = !isImage && buf.subarray(0, probeLen).includes(0);

  return {
    ok: true,
    path: safeRel,
    absPath,
    name: path.basename(absPath),
    ext,
    isMarkdown: ext === ".md" || ext === ".mdx",
    isImage,
    isBinary,
    size: st.size,
    truncated: st.size > MAX_PREVIEW_BYTES,
    content: isBinary || isImage ? "" : buf.toString("utf8"),
  };
}
