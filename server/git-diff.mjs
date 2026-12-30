import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const GIT_TIMEOUT_MS = 10_000;
const MAX_DIFF_BYTES = 512 * 1024;
const MAX_UNTRACKED_BYTES = 256 * 1024;

async function runGit(cwd, args, { maxBuffer = 4 * 1024 * 1024 } = {}) {
  return execFileAsync("git", args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

/**
 * Resolve the Git repository root for `cwd`, or return `null` if not inside a Git repo.
 */
export async function resolveGitRoot(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  try {
    const { stdout } = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
    const root = stdout.trim();
    return root ? fs.realpathSync(root) : null;
  } catch {
    return null;
  }
}

/**
 * Validate a repo-relative file path stays strictly inside `repoRoot` (blocks traversal & symlinks escaping root).
 */
function assertSafeRepoRelPath(repoRoot, rawRelPath) {
  const clean = String(rawRelPath || "").replace(/\\/g, "/").trim();
  if (!clean || clean.includes("\0") || path.isAbsolute(clean)) {
    throw new Error("无效的文件路径");
  }
  const normalized = path.posix.normalize(clean);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    throw new Error("拒绝访问仓库目录之外的路径");
  }
  const abs = path.resolve(repoRoot, normalized);
  if (abs !== repoRoot && !abs.startsWith(repoRoot + path.sep)) {
    throw new Error("路径越界");
  }
  if (fs.existsSync(abs)) {
    const real = fs.realpathSync(abs);
    if (real !== repoRoot && !real.startsWith(repoRoot + path.sep)) {
      throw new Error("拒绝跟随指向仓库外部的符号链接");
    }
  }
  return { relPath: normalized, absPath: abs };
}

function parseNumstat(stdout) {
  const map = new Map();
  for (const line of String(stdout || "").split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? null : Number(parts[0]);
    const deleted = parts[1] === "-" ? null : Number(parts[1]);
    const file = parts.slice(2).join("\t");
    map.set(file, { added, deleted, binary: parts[0] === "-" || parts[1] === "-" });
  }
  return map;
}

/**
 * Inspect Git working tree status for `cwd`: branch, staged/unstaged/untracked files + line counts.
 */
export async function getGitStatus(cwd) {
  const repoRoot = await resolveGitRoot(cwd);
  if (!repoRoot) {
    return { ok: true, isRepo: false, cwd, files: [], totals: { added: 0, deleted: 0, count: 0 } };
  }

  let branch = "";
  try {
    const { stdout } = await runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
    branch = stdout.trim();
  } catch {}

  const [porcelainRes, unstagedStatRes, stagedStatRes] = await Promise.all([
    runGit(repoRoot, ["status", "--porcelain=v1", "-uall", "-z"]),
    runGit(repoRoot, ["diff", "--numstat"]).catch(() => ({ stdout: "" })),
    runGit(repoRoot, ["diff", "--cached", "--numstat"]).catch(() => ({ stdout: "" })),
  ]);

  const unstagedStats = parseNumstat(unstagedStatRes.stdout);
  const stagedStats = parseNumstat(stagedStatRes.stdout);

  const entries = porcelainRes.stdout.split("\0").filter(Boolean);
  const files = [];
  let totalAdded = 0;
  let totalDeleted = 0;

  for (let i = 0; i < entries.length; i++) {
    const rec = entries[i];
    if (rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    let filePath = rec.slice(3);
    let oldPath = null;
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      oldPath = entries[i + 1] || null;
      i += 1;
    }

    const isUntracked = x === "?" && y === "?";
    const staged = !isUntracked && x !== " ";
    const unstaged = isUntracked || y !== " ";

    const stU = unstagedStats.get(filePath);
    const stS = stagedStats.get(filePath);
    let added = (stU?.added || 0) + (stS?.added || 0);
    const deleted = (stU?.deleted || 0) + (stS?.deleted || 0);
    const binary = Boolean(stU?.binary || stS?.binary);

    if (isUntracked && added === 0) {
      try {
        const abs = path.join(repoRoot, filePath);
        const stat = fs.statSync(abs);
        if (stat.isFile() && stat.size <= MAX_UNTRACKED_BYTES) {
          const buf = fs.readFileSync(abs);
          if (!buf.includes(0)) {
            added = buf.toString("utf8").split("\n").length;
          }
        }
      } catch {}
    }

    totalAdded += added;
    totalDeleted += deleted;

    files.push({
      path: filePath,
      oldPath,
      indexStatus: x,
      worktreeStatus: y,
      status: isUntracked ? "untracked" : staged && unstaged ? "mixed" : staged ? "staged" : "modified",
      staged,
      unstaged,
      added,
      deleted,
      binary,
    });
  }

  return {
    ok: true,
    isRepo: true,
    repoRoot,
    branch,
    files,
    totals: { added: totalAdded, deleted: totalDeleted, count: files.length },
  };
}

/**
 * Read unified diff for a specific file in `cwd` (supports staged, unstaged, and untracked files).
 */
export async function getGitFileDiff(cwd, relPath, { staged = false } = {}) {
  const repoRoot = await resolveGitRoot(cwd);
  if (!repoRoot) return { ok: false, error: "当前目录不是 Git 仓库" };
  const safe = assertSafeRepoRelPath(repoRoot, relPath);

  // Check if file is untracked
  const statusOut = (
    await runGit(repoRoot, ["status", "--porcelain=v1", "--", safe.relPath]).catch(() => ({ stdout: "" }))
  ).stdout;
  const isUntracked = statusOut.startsWith("?? ");

  if (isUntracked && !staged) {
    if (!fs.existsSync(safe.absPath)) {
      return { ok: true, path: safe.relPath, diff: "", untracked: true, tooLarge: false };
    }
    const stat = fs.statSync(safe.absPath);
    if (stat.size > MAX_UNTRACKED_BYTES) {
      return {
        ok: true,
        path: safe.relPath,
        diff: "",
        untracked: true,
        tooLarge: true,
        reason: `新文件体积较大 (${Math.round(stat.size / 1024)} KB)，已省略内联 Diff`,
      };
    }
    const buf = fs.readFileSync(safe.absPath);
    if (buf.includes(0)) {
      return { ok: true, path: safe.relPath, diff: "", untracked: true, binary: true };
    }
    const lines = buf.toString("utf8").split("\n");
    const synthetic = [
      `diff --git a/${safe.relPath} b/${safe.relPath}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${safe.relPath}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((l) => `+${l}`),
    ].join("\n");
    return { ok: true, path: safe.relPath, diff: synthetic, untracked: true, tooLarge: false };
  }

  const args = staged
    ? ["diff", "--cached", "--no-color", "--unified=3", "--", safe.relPath]
    : ["diff", "--no-color", "--unified=3", "--", safe.relPath];
  const { stdout } = await runGit(repoRoot, args, { maxBuffer: 6 * 1024 * 1024 });
  const byteLen = Buffer.byteLength(stdout, "utf8");
  if (byteLen > MAX_DIFF_BYTES) {
    return {
      ok: true,
      path: safe.relPath,
      diff: stdout.slice(0, MAX_DIFF_BYTES),
      tooLarge: true,
      reason: `Diff 超过 512 KB (${Math.round(byteLen / 1024)} KB)，已截断展示`,
    };
  }
  return { ok: true, path: safe.relPath, diff: stdout, staged, tooLarge: false };
}

export async function stageGitFile(cwd, relPath) {
  const repoRoot = await resolveGitRoot(cwd);
  if (!repoRoot) throw new Error("当前目录不是 Git 仓库");
  if (relPath === "*" || relPath === ".") {
    await runGit(repoRoot, ["add", "-A"]);
  } else {
    const safe = assertSafeRepoRelPath(repoRoot, relPath);
    await runGit(repoRoot, ["add", "--", safe.relPath]);
  }
  return getGitStatus(repoRoot);
}

export async function unstageGitFile(cwd, relPath) {
  const repoRoot = await resolveGitRoot(cwd);
  if (!repoRoot) throw new Error("当前目录不是 Git 仓库");
  if (relPath === "*" || relPath === ".") {
    await runGit(repoRoot, ["reset", "HEAD", "--"]);
  } else {
    const safe = assertSafeRepoRelPath(repoRoot, relPath);
    await runGit(repoRoot, ["reset", "HEAD", "--", safe.relPath]);
  }
  return getGitStatus(repoRoot);
}

export async function discardGitFile(cwd, relPath) {
  const repoRoot = await resolveGitRoot(cwd);
  if (!repoRoot) throw new Error("当前目录不是 Git 仓库");
  const safe = assertSafeRepoRelPath(repoRoot, relPath);
  const statusOut = (
    await runGit(repoRoot, ["status", "--porcelain=v1", "--", safe.relPath]).catch(() => ({ stdout: "" }))
  ).stdout;
  if (statusOut.startsWith("?? ")) {
    fs.rmSync(safe.absPath, { recursive: true, force: true });
  } else {
    await runGit(repoRoot, ["checkout", "--", safe.relPath]);
  }
  return getGitStatus(repoRoot);
}
