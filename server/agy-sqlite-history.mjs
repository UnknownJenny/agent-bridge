import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import {
  closeAntigravityNativePeer,
  forkAntigravitySession,
  isAntigravityNativeRunning,
  readAntigravityTranscript,
  resolveAntigravitySessionLocation,
} from "./antigravity-driver.mjs";

const DEFAULT_CLI_PROJECT_ID = "default-cli-project";
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

// ---------------------------------------------------------------------------
// Minimal protobuf wire helpers for Antigravity SQLite metadata blobs
// ---------------------------------------------------------------------------

function decodeVarint(buf, start) {
  let value = 0n;
  for (let i = 0; i < 10; i++) {
    const byte = buf[start + i];
    if (byte === undefined || (i === 9 && byte > 1)) return null;
    value |= BigInt(byte & 0x7f) << BigInt(i * 7);
    if ((byte & 0x80) === 0) return [value, start + i + 1];
  }
  return null;
}

function encodeVarint(value) {
  const bytes = [];
  let rem = value >>> 0;
  while (rem >= 0x80) {
    bytes.push((rem & 0x7f) | 0x80);
    rem >>>= 7;
  }
  bytes.push(rem);
  return Buffer.from(bytes);
}

function encodeLengthDelimited(fieldNumber, payload) {
  const body = Buffer.from(payload);
  return Buffer.concat([
    encodeVarint((fieldNumber << 3) | 2),
    encodeVarint(body.length),
    body,
  ]);
}

function readProtoFields(blob) {
  if (!(blob instanceof Uint8Array)) return null;
  const fields = [];
  let offset = 0;
  while (offset < blob.length) {
    if (fields.length >= 10_000) return null;
    const tag = decodeVarint(blob, offset);
    if (!tag || tag[0] < 8n || tag[0] > 0xffffffffn) return null;
    offset = tag[1];
    const number = Number(tag[0] >> 3n);
    const wire = Number(tag[0] & 7n);
    if (wire === 0) {
      const val = decodeVarint(blob, offset);
      if (!val) return null;
      fields.push({ number, wire, value: val[0] });
      offset = val[1];
    } else if (wire === 1 || wire === 5) {
      const len = wire === 1 ? 8 : 4;
      if (offset + len > blob.length) return null;
      fields.push({ number, wire, value: blob.subarray(offset, offset + len) });
      offset += len;
    } else if (wire === 2) {
      const len = decodeVarint(blob, offset);
      if (!len || len[0] > BigInt(blob.length - len[1])) return null;
      offset = len[1];
      const end = offset + Number(len[0]);
      fields.push({ number, wire, value: blob.subarray(offset, end) });
      offset = end;
    } else {
      return null;
    }
  }
  return fields;
}

function generatorStepIndices(fields) {
  const out = [];
  for (const item of fields) {
    if (item.number !== 2) continue;
    if (item.wire === 0 && typeof item.value === "bigint") {
      if (item.value > 0xffffffffn) return null;
      out.push(Number(item.value));
    } else if (item.wire === 2 && item.value instanceof Uint8Array) {
      for (let off = 0; off < item.value.length;) {
        const parsed = decodeVarint(item.value, off);
        if (!parsed || parsed[0] > 0xffffffffn) return null;
        out.push(Number(parsed[0]));
        off = parsed[1];
      }
    } else {
      return null;
    }
  }
  return out;
}

function minimalTrajectoryMetadataBlob(cascadeId, projectId = DEFAULT_CLI_PROJECT_ID) {
  return Buffer.concat([
    encodeLengthDelimited(6, Buffer.from(cascadeId, "utf8")),
    encodeLengthDelimited(18, Buffer.from(projectId, "utf8")),
  ]);
}

function minimalRawSummaryBlob(trajectoryId, metadataBlob) {
  return Buffer.concat([
    encodeLengthDelimited(4, Buffer.from(trajectoryId, "utf8")),
    Buffer.from([0x28, 0x01]),
    encodeLengthDelimited(17, metadataBlob),
    Buffer.from([0xb0, 0x01, 0x04]),
  ]);
}

function rewriteTrajectoryMetadataCascadeId(blob, cascadeId) {
  const chunks = [];
  let offset = 0;
  let wroteCascadeId = false;
  let hasProjectId = false;
  while (offset < blob.length) {
    const fieldStart = offset;
    const tagParsed = decodeVarint(blob, offset);
    if (!tagParsed) return null;
    const [tag, afterTag] = tagParsed;
    if (tag < 8n || tag > 0xffffffffn) return null;
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNumber === 6 && wireType !== 2) return null;
    offset = afterTag;
    if (wireType === 0) {
      const val = decodeVarint(blob, offset);
      if (!val) return null;
      offset = val[1];
    } else if (wireType === 1) {
      if (offset + 8 > blob.length) return null;
      offset += 8;
    } else if (wireType === 2) {
      const lenParsed = decodeVarint(blob, offset);
      if (!lenParsed) return null;
      const [length, afterLen] = lenParsed;
      if (length > BigInt(blob.length - afterLen)) return null;
      offset = afterLen + Number(length);
      if (fieldNumber === 6) {
        if (!wroteCascadeId) {
          chunks.push(encodeLengthDelimited(6, Buffer.from(cascadeId, "utf8")));
          wroteCascadeId = true;
        }
        continue;
      }
      if (fieldNumber === 18) hasProjectId = true;
    } else if (wireType === 5) {
      if (offset + 4 > blob.length) return null;
      offset += 4;
    } else {
      return null;
    }
    chunks.push(Buffer.from(blob.subarray(fieldStart, offset)));
  }
  if (!wroteCascadeId) {
    chunks.push(encodeLengthDelimited(6, Buffer.from(cascadeId, "utf8")));
  }
  if (!hasProjectId) {
    chunks.push(encodeLengthDelimited(18, Buffer.from(DEFAULT_CLI_PROJECT_ID, "utf8")));
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------------------
// Internal DB helpers
// ---------------------------------------------------------------------------

function resolveDbPaths(conversationId, { baseDir = null } = {}) {
  if (!conversationId || !SAFE_ID_RE.test(conversationId)) return null;
  let dir = baseDir;
  let appDataDir = baseDir ? path.basename(baseDir) : "";
  if (!dir) {
    const loc = resolveAntigravitySessionLocation(conversationId);
    if (!loc) return null;
    dir = loc.dir;
    appDataDir = loc.appDataDir;
  }
  const dbPath = path.join(dir, "conversations", `${conversationId}.db`);
  const summariesPath = path.join(dir, "conversation_summaries.db");
  return { dir, appDataDir, dbPath, summariesPath };
}

function isSummaryRunning(summariesPath, conversationId) {
  if (!fs.existsSync(summariesPath)) return false;
  let db;
  try {
    db = new DatabaseSync(summariesPath, { readOnly: true });
    const row = db
      .prepare("SELECT status FROM conversation_summaries WHERE conversation_id = ? LIMIT 1")
      .get(conversationId);
    return String(row?.status || "") === "CASCADE_RUN_STATUS_RUNNING";
  } catch {
    return false;
  } finally {
    try { db?.close(); } catch {}
  }
}

function parseStepCutoff(beforeTurnId) {
  const m = String(beforeTurnId || "").trim().match(/^step:(\d+)$/);
  return m ? Number(m[1]) : null;
}

/**
 * Truncate steps & ordinal metadata tables in an open Antigravity conversation SQLite DB
 * strictly at `idx < cutoffIndex` inside the caller's transaction.
 */
function truncateConversationDbAt(db, cutoffIndex) {
  db.prepare("DELETE FROM steps WHERE idx >= ?").run(cutoffIndex);

  const tableStepFields = {
    gen_metadata: [],
    executor_metadata: [3],
    parent_references: [2],
    battle_mode_infos: [3, 4],
  };

  for (const [table, stepFields] of Object.entries(tableStepFields)) {
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists) continue;
    if (cutoffIndex === 0) {
      db.exec(`DELETE FROM ${table}`);
      continue;
    }
    const rows = db.prepare(`SELECT idx, data FROM ${table} ORDER BY idx`).all();
    if (table === "gen_metadata") {
      let last = -1;
      for (const row of rows) {
        const fields = readProtoFields(row.data);
        const indices = fields && generatorStepIndices(fields);
        if (!indices) throw new Error("Invalid native gen_metadata blob");
        if (indices.some((s) => s >= cutoffIndex)) break;
        if (indices.length > 0) last = Number(row.idx);
      }
      db.prepare("DELETE FROM gen_metadata WHERE idx > ?").run(last);
      continue;
    }
    const del = db.prepare(`DELETE FROM ${table} WHERE idx = ?`);
    const move = db.prepare(`UPDATE ${table} SET idx = ? WHERE idx = ?`);
    let next = 0;
    for (const row of rows) {
      const fields = readProtoFields(row.data);
      if (!fields) throw new Error(`Invalid native ${table} blob`);
      const outside = fields.some(
        (f) =>
          stepFields.includes(f.number) &&
          typeof f.value === "bigint" &&
          BigInt.asIntN(32, f.value) >= BigInt(cutoffIndex),
      );
      if (outside) {
        del.run(Number(row.idx));
      } else {
        if (Number(row.idx) !== next) move.run(next, Number(row.idx));
        next++;
      }
    }
  }
}

function syncSummaryRow(summariesPath, sourceId, targetId, targetDbPath, { insert = false } = {}) {
  if (!fs.existsSync(summariesPath)) return;
  const summaries = new DatabaseSync(summariesPath);
  const derived = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const template = summaries
      .prepare("SELECT * FROM conversation_summaries WHERE conversation_id = ?")
      .get(sourceId);
    if (!template) return;

    const metaRow = derived
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'")
      .get();
    const trajRow = derived
      .prepare("SELECT trajectory_id FROM trajectory_meta LIMIT 1")
      .get();
    const stepCount = Number(derived.prepare("SELECT count(*) AS n FROM steps").get()?.n ?? 0);
    const lastInput = derived
      .prepare("SELECT idx FROM steps WHERE step_type = 14 ORDER BY idx DESC LIMIT 1")
      .get();
    const nowIso = new Date().toISOString();
    const rawSummary =
      metaRow?.data instanceof Uint8Array && trajRow?.trajectory_id
        ? minimalRawSummaryBlob(String(trajRow.trajectory_id), metaRow.data)
        : template.raw_summary;

    if (insert) {
      const row = {
        ...template,
        conversation_id: targetId,
        status: "CASCADE_RUN_STATUS_IDLE",
        step_count: stepCount,
        last_user_input_step_index: lastInput?.idx ?? -1,
        not_fully_idle: 0,
        killed: 0,
        last_modified_time: nowIso,
        raw_summary: rawSummary,
      };
      const cols = Object.keys(template);
      const colList = cols.map((c) => `"${c.replaceAll('"', '""')}"`).join(",");
      summaries
        .prepare(`INSERT OR REPLACE INTO conversation_summaries (${colList}) VALUES (${cols.map(() => "?").join(",")})`)
        .run(...cols.map((c) => row[c] ?? null));
    } else {
      summaries
        .prepare(
          `UPDATE conversation_summaries
           SET status = 'CASCADE_RUN_STATUS_IDLE',
               step_count = ?,
               last_user_input_step_index = ?,
               last_modified_time = ?,
               raw_summary = ?
           WHERE conversation_id = ?`,
        )
        .run(stepCount, lastInput?.idx ?? -1, nowIso, rawSummary, targetId);
    }
  } finally {
    try { derived.close(); } catch {}
    try { summaries.close(); } catch {}
  }
}

// ---------------------------------------------------------------------------
// Public API (matches server/native-history.mjs contract)
// ---------------------------------------------------------------------------

/**
 * List native user turns from an Antigravity `.db` conversation (`step_type = 14`),
 * enriched with readable prompt previews from `transcript.jsonl` when available.
 */
export function listAntigravityNativeTurns(
  conversationId,
  { limit = 40, cursor = null, baseDir = null } = {},
) {
  const paths = resolveDbPaths(conversationId, { baseDir });
  if (!paths || !fs.existsSync(paths.dbPath)) {
    return { ok: false, error: "未找到该 Antigravity 会话的原生 SQLite 历史文件" };
  }

  let db;
  let stepRows = [];
  try {
    db = new DatabaseSync(paths.dbPath, { readOnly: true });
    stepRows = db
      .prepare("SELECT idx, status FROM steps WHERE step_type = 14 ORDER BY idx ASC")
      .all();
  } catch (err) {
    return { ok: false, error: `读取 Antigravity 原生轮次失败: ${err?.message || err}` };
  } finally {
    try { db?.close(); } catch {}
  }

  // Enrich with user text previews from transcript.jsonl when present
  let userTexts = [];
  try {
    const turns = baseDir ? [] : readAntigravityTranscript(conversationId, 0, 400);
    userTexts = (Array.isArray(turns) ? turns : [])
      .filter((t) => t.role === "user")
      .map((t) => String(t.text || "").trim());
  } catch {}

  const allTurns = stepRows.map((r, ordinal) => {
    const preview = userTexts[ordinal] || `第 ${ordinal + 1} 轮 (step #${r.idx})`;
    return {
      id: `step:${r.idx}`,
      stepIndex: Number(r.idx),
      ordinal: ordinal + 1,
      status: Number(r.status) === 2 ? "inProgress" : "completed",
      items: [{ type: "userMessage", content: [{ text: preview }] }],
    };
  });

  // Reverse chronological pagination (newest first), matching Codex turns/list UX
  const newestFirst = [...allTurns].reverse();
  const offset = cursor ? Math.max(0, Number(cursor) || 0) : 0;
  const pageSize = Math.max(1, Math.min(100, Number(limit) || 40));
  const slice = newestFirst.slice(offset, offset + pageSize);
  const nextCursor = offset + slice.length < newestFirst.length ? String(offset + slice.length) : null;

  return { ok: true, data: slice, nextCursor };
}

/**
 * Fork an Antigravity conversation at an arbitrary turn (`beforeTurnId: "step:<idx>"`)
 * via WAL-safe SQLite `backup()`. Falls back to native ACP `session/fork` when
 * forking from the end (no `beforeTurnId`).
 */
export async function forkAntigravityNativeSession({
  conversationId,
  cwd,
  appDataDir,
  beforeTurnId = "",
  baseDir = null,
}) {
  if (!beforeTurnId && !baseDir) {
    return forkAntigravitySession({ conversationId, cwd, appDataDir });
  }

  const paths = resolveDbPaths(conversationId, { baseDir });
  if (!paths || !fs.existsSync(paths.dbPath)) {
    return { ok: false, error: "原厂 Antigravity SQLite 会话文件不存在" };
  }
  if (!baseDir && (isAntigravityNativeRunning(conversationId) || isSummaryRunning(paths.summariesPath, conversationId))) {
    return { ok: false, error: "请先停止原厂当前轮再创建分支" };
  }

  const cutoff = beforeTurnId ? parseStepCutoff(beforeTurnId) : null;
  if (beforeTurnId && cutoff === null) {
    return { ok: false, error: `无效的轮次标识: ${beforeTurnId}` };
  }

  const derivedId = crypto.randomUUID();
  const targetDbPath = path.join(paths.dir, "conversations", `${derivedId}.db`);
  let created = false;
  let source;
  try {
    source = new DatabaseSync(paths.dbPath, { readOnly: true });
    if (cutoff !== null) {
      const hit = source
        .prepare("SELECT idx FROM steps WHERE idx = ? AND step_type = 14 LIMIT 1")
        .get(cutoff);
      if (!hit) {
        return { ok: false, error: `未找到目标轮次 (${beforeTurnId})` };
      }
    }
    await fsp.mkdir(path.dirname(targetDbPath), { recursive: true });
    await backup(source, targetDbPath);
    created = true;
  } catch (err) {
    if (created) {
      try { fs.unlinkSync(targetDbPath); } catch {}
    }
    return { ok: false, error: `WAL 克隆原厂会话失败: ${err?.message || err}` };
  } finally {
    try { source?.close(); } catch {}
  }

  const target = new DatabaseSync(targetDbPath);
  try {
    target.exec("BEGIN IMMEDIATE");
    target.prepare("UPDATE trajectory_meta SET cascade_id = ?").run(derivedId);
    const metaRow = target
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'")
      .get();
    const rewritten =
      metaRow?.data instanceof Uint8Array
        ? rewriteTrajectoryMetadataCascadeId(metaRow.data, derivedId)
        : minimalTrajectoryMetadataBlob(derivedId);
    if (!rewritten) throw new Error("无法重写原厂 trajectory_metadata_blob");
    target
      .prepare("INSERT OR REPLACE INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)")
      .run(rewritten);
    if (cutoff !== null) {
      truncateConversationDbAt(target, cutoff);
    }
    target.exec("COMMIT");
  } catch (err) {
    try { target.exec("ROLLBACK"); } catch {}
    try { target.close(); } catch {}
    try { fs.unlinkSync(targetDbPath); } catch {}
    return { ok: false, error: `裁剪分支历史失败: ${err?.message || err}` };
  }
  target.close();

  try {
    syncSummaryRow(paths.summariesPath, conversationId, derivedId, targetDbPath, { insert: true });
  } catch {}

  return {
    ok: true,
    thread: { id: derivedId },
    sessionKey: `antigravity:${derivedId}`,
  };
}

/**
 * Revert an idle Antigravity conversation in-place to strictly before `beforeTurnId`
 * (`step:<idx>`). Only rewrites model history in `.db`; never touches workspace files.
 */
export async function revertAntigravityNativeSession({
  conversationId,
  beforeTurnId,
  confirm = false,
  baseDir = null,
}) {
  if (confirm !== true) {
    return { ok: false, error: "回退需要明确确认" };
  }
  const cutoff = parseStepCutoff(beforeTurnId);
  if (cutoff === null) {
    return { ok: false, error: "请选择要回退到的具体轮次" };
  }
  const paths = resolveDbPaths(conversationId, { baseDir });
  if (!paths || !fs.existsSync(paths.dbPath)) {
    return { ok: false, error: "原厂 Antigravity SQLite 会话文件不存在" };
  }
  if (!baseDir && (isAntigravityNativeRunning(conversationId) || isSummaryRunning(paths.summariesPath, conversationId))) {
    return { ok: false, error: "会话仍在运行中，请先停止后再回退" };
  }

  // Drop any cached idle ACP peer so the next turn reloads the reverted SQLite DB cleanly
  if (!baseDir) closeAntigravityNativePeer(conversationId);

  let db;
  try {
    db = new DatabaseSync(paths.dbPath);
    db.exec("BEGIN IMMEDIATE");
    const hit = db
      .prepare("SELECT idx FROM steps WHERE idx = ? AND step_type = 14 LIMIT 1")
      .get(cutoff);
    if (!hit) {
      db.exec("ROLLBACK");
      return { ok: false, error: `未找到目标轮次 (${beforeTurnId})` };
    }
    truncateConversationDbAt(db, cutoff);
    db.exec("COMMIT");
  } catch (err) {
    try { db?.exec("ROLLBACK"); } catch {}
    return { ok: false, error: `回退原厂上下文失败: ${err?.message || err}` };
  } finally {
    try { db?.close(); } catch {}
  }

  try {
    syncSummaryRow(paths.summariesPath, conversationId, conversationId, paths.dbPath, {
      insert: false,
    });
  } catch {}

  return { ok: true, revertedBefore: beforeTurnId };
}

export async function antigravityHistoryRequest(peer, action, options = {}) {
  if (action === "turns") {
    return listAntigravityNativeTurns(peer.sessionId, options);
  }
  if (action === "fork") {
    return forkAntigravityNativeSession({
      conversationId: peer.sessionId,
      cwd: peer.cwd,
      appDataDir: peer.appDataDir,
      beforeTurnId: options.beforeTurnId,
    });
  }
  if (action === "revert") {
    return revertAntigravityNativeSession({
      conversationId: peer.sessionId,
      beforeTurnId: options.beforeTurnId,
      confirm: options.confirm,
    });
  }
  return { ok: false, error: "不支持的历史操作" };
}
