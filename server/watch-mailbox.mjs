import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_WATCH_TIMEOUT_MS = 29 * 60 * 1000;
const DELIVERY_WINDOW_MS = 6 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 3_000;
const MAX_MAILBOX_ITEMS_PER_PEER = 50;
const MAX_MAILBOX_BYTES_PER_PEER = 256 * 1024;
const MAX_UNDELIVERABLE_HISTORY = 50;

const id8 = () => crypto.randomBytes(4).toString("hex");

/**
 * Lightweight Async Watch + Mailbox coordinator (inspired by CodexHost thread-watch/mailbox).
 *
 * - `registerWatch({ targetPeerId, notifyPeerId, timeoutMs })`:
 *     One-shot async watcher. Fires ONCE when target stops running or enters `needsInput`,
 *     waking `notifyPeerId` with a structured summary notice.
 * - `sendMailbox({ fromPeerId, toPeerId, text, watch, timeoutMs })`:
 *     If target is idle & mailbox empty -> delivers immediately (`delivery: "started"`).
 *     If target is busy -> queues in mailbox (`delivery: "mailbox"`), coalescing all
 *     pending mailbox entries + due watch notices into ONE turn as soon as target is idle.
 * - Delivery safety invariant:
 *     ONLY retries on confirmed `busy` or `notStarted`. Never retries uncertain outcomes
 *     (prevents double-execution of an already-started turn).
 */
export class WatchMailboxManager {
  constructor({ dataDir, inspectPeer, deliverToPeer, onUpdate }) {
    this.file = path.join(dataDir, "watch-mailbox.json");
    this.inspectPeer = inspectPeer;
    this.deliverToPeer = deliverToPeer;
    this.onUpdate = onUpdate;
    this.watches = new Map(); // id -> watch record
    this.mailboxes = new Map(); // toPeerId -> entry[]
    this.undeliverable = [];
    this.inFlightNotify = new Set(); // notifyPeerId currently delivering
    this.timer = null;
    this.#load();
    this.#ensureTimer();
  }

  #load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      for (const w of Array.isArray(raw?.watches) ? raw.watches : []) {
        if (w?.id && w.targetPeerId && w.notifyPeerId) this.watches.set(w.id, w);
      }
      if (raw?.mailboxes && typeof raw.mailboxes === "object") {
        for (const [k, arr] of Object.entries(raw.mailboxes)) {
          if (Array.isArray(arr) && arr.length > 0) this.mailboxes.set(k, arr);
        }
      }
      if (Array.isArray(raw?.undeliverable)) {
        this.undeliverable = raw.undeliverable.slice(-MAX_UNDELIVERABLE_HISTORY);
      }
    } catch {}
  }

  #save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      const payload = {
        watches: Array.from(this.watches.values()),
        mailboxes: Object.fromEntries(this.mailboxes.entries()),
        undeliverable: this.undeliverable.slice(-MAX_UNDELIVERABLE_HISTORY),
      };
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  #hasActiveWork() {
    if (this.watches.size > 0) return true;
    for (const arr of this.mailboxes.values()) {
      if (arr.length > 0) return true;
    }
    return false;
  }

  #ensureTimer() {
    if (!this.#hasActiveWork()) {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      return;
    }
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.tick().catch(() => {});
      }, POLL_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  shutdown() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  #recordUndeliverable(entry, reason) {
    this.undeliverable.push({
      ...entry,
      reason,
      failedAtMs: Date.now(),
    });
    if (this.undeliverable.length > MAX_UNDELIVERABLE_HISTORY) {
      this.undeliverable.splice(0, this.undeliverable.length - MAX_UNDELIVERABLE_HISTORY);
    }
  }

  listSnapshot({ notifyPeerId = null } = {}) {
    const now = Date.now();
    let watches = Array.from(this.watches.values()).map((w) => ({
      ...w,
      watchedForMs: Math.max(0, now - (w.createdAtMs || now)),
    }));
    const mailboxes = [];
    for (const [toPeerId, list] of this.mailboxes.entries()) {
      for (const item of list) {
        mailboxes.push({ ...item, toPeerId });
      }
    }
    if (notifyPeerId) {
      watches = watches.filter((w) => w.notifyPeerId === notifyPeerId);
    }
    return {
      watches,
      mailboxes: notifyPeerId ? mailboxes.filter((m) => m.toPeerId === notifyPeerId) : mailboxes,
      undeliverable: notifyPeerId
        ? this.undeliverable.filter((u) => u.notifyPeerId === notifyPeerId || u.toPeerId === notifyPeerId)
        : this.undeliverable,
    };
  }

  async registerWatch({ targetPeerId, notifyPeerId, timeoutMs = DEFAULT_WATCH_TIMEOUT_MS, allowIdleRegister = false }) {
    if (!targetPeerId || !notifyPeerId) {
      throw new Error("targetPeerId and notifyPeerId are required");
    }
    if (targetPeerId === notifyPeerId) {
      throw new Error("Cannot watch self");
    }

    const status = await this.inspectPeer(targetPeerId);
    if (!allowIdleRegister) {
      if (status.state === "notFound") {
        return { ok: true, state: "notFound", targetPeerId };
      }
      if (status.state === "needsInput") {
        return {
          ok: true,
          state: "alreadyNeedsInput",
          targetPeerId,
          pendingQuestions: status.pendingQuestions || [],
        };
      }
      if (status.state === "idle") {
        return {
          ok: true,
          state: "alreadyTerminal",
          targetPeerId,
          title: status.title || targetPeerId,
        };
      }
    }

    // Reuse an existing active watch for the same pair
    for (const existing of this.watches.values()) {
      if (
        existing.targetPeerId === targetPeerId &&
        existing.notifyPeerId === notifyPeerId &&
        existing.state === "watching"
      ) {
        return { ok: true, state: "watching", watch: existing, reused: true };
      }
    }

    const now = Date.now();
    const boundedTimeout = Math.max(5_000, Math.min(6 * 60 * 60 * 1000, Number(timeoutMs || DEFAULT_WATCH_TIMEOUT_MS)));
    const watch = {
      id: `w_${id8()}`,
      targetPeerId,
      targetTitle: status.title || targetPeerId,
      notifyPeerId,
      state: "watching", // watching | pendingDelivery
      outcome: null,
      detail: "",
      createdAtMs: now,
      expiresAtMs: now + boundedTimeout,
      deliverDeadlineMs: null,
    };
    this.watches.set(watch.id, watch);
    this.#save();
    this.#ensureTimer();
    this.onUpdate?.("watch_updated");
    return { ok: true, state: "watching", watch };
  }

  unwatch({ watchId = null, notifyPeerId = null, targetPeerId = null } = {}) {
    let removed = 0;
    for (const [id, w] of this.watches.entries()) {
      if (watchId && id === watchId) {
        this.watches.delete(id);
        removed++;
        continue;
      }
      if (!watchId && notifyPeerId && w.notifyPeerId === notifyPeerId) {
        if (!targetPeerId || w.targetPeerId === targetPeerId) {
          this.watches.delete(id);
          removed++;
        }
      }
    }
    if (removed > 0) {
      this.#save();
      this.#ensureTimer();
      this.onUpdate?.("watch_updated");
    }
    return { ok: true, removed };
  }

  async sendMailbox({ fromPeerId, toPeerId, text, watch = false, timeoutMs = DEFAULT_WATCH_TIMEOUT_MS }) {
    const cleanText = String(text || "").trim();
    if (!toPeerId || !cleanText) {
      throw new Error("toPeerId and text are required");
    }
    const existingQueue = this.mailboxes.get(toPeerId) || [];
    const targetStatus = await this.inspectPeer(toPeerId);

    // Direct delivery only when target is idle AND mailbox is empty (preserves FIFO)
    if (targetStatus.state === "idle" && existingQueue.length === 0 && !this.inFlightNotify.has(toPeerId)) {
      const res = await this.deliverToPeer(toPeerId, cleanText, { fromPeerId, kind: "mailbox_direct" });
      if (res.ok) {
        let watchResult = null;
        if (watch && fromPeerId && fromPeerId !== toPeerId) {
          watchResult = await this.registerWatch({
            targetPeerId: toPeerId,
            notifyPeerId: fromPeerId,
            timeoutMs,
            allowIdleRegister: true,
          });
        }
        return { ok: true, delivery: "started", watch: watchResult };
      }
      if (!res.busy && !res.notStarted) {
        return { ok: false, error: res.error || "投递失败", uncertain: Boolean(res.uncertain) };
      }
      // Fall through to queue in mailbox when confirmed busy / notStarted
    }

    // Enforce per-peer mailbox bounds (50 entries / 256 KiB)
    const entryBytes = Buffer.byteLength(cleanText, "utf8");
    const totalBytes = existingQueue.reduce((sum, x) => sum + Buffer.byteLength(x.text || "", "utf8"), 0);
    if (existingQueue.length >= MAX_MAILBOX_ITEMS_PER_PEER || totalBytes + entryBytes > MAX_MAILBOX_BYTES_PER_PEER) {
      return { ok: false, code: "MAILBOX_FULL", error: "目标会话信箱已满（上限 50 条 / 256 KiB）" };
    }

    const now = Date.now();
    const item = {
      id: `mb_${id8()}`,
      fromPeerId: fromPeerId || "unknown",
      toPeerId,
      text: cleanText,
      createdAtMs: now,
      deliverDeadlineMs: now + DELIVERY_WINDOW_MS,
      watchAfterDelivery:
        watch && fromPeerId && fromPeerId !== toPeerId
          ? { notifyPeerId: fromPeerId, timeoutMs }
          : null,
    };
    existingQueue.push(item);
    this.mailboxes.set(toPeerId, existingQueue);
    this.#save();
    this.#ensureTimer();
    this.onUpdate?.("watch_updated");
    return {
      ok: true,
      delivery: "mailbox",
      mailboxId: item.id,
      queuedCount: existingQueue.length,
      targetState: targetStatus.state,
      watch: item.watchAfterDelivery ? { state: "afterDelivery" } : null,
    };
  }

  /** Event-driven nudge when a peer transitions to idle or needsInput. */
  async nudge(peerId = null) {
    return this.tick(peerId);
  }

  async tick(hintPeerId = null) {
    const now = Date.now();
    let changed = false;

    // 1. Advance active watches
    const statusCache = new Map();
    const getStatus = async (pid) => {
      if (!statusCache.has(pid)) statusCache.set(pid, await this.inspectPeer(pid));
      return statusCache.get(pid);
    };

    for (const w of this.watches.values()) {
      if (w.state !== "watching") continue;
      if (hintPeerId && w.targetPeerId !== hintPeerId && now < w.expiresAtMs) continue;
      const st = await getStatus(w.targetPeerId);
      if (st.title) w.targetTitle = st.title;

      if (st.state === "notFound") {
        w.state = "pendingDelivery";
        w.outcome = "notFound";
        w.detail = "目标会话已不存在";
        w.deliverDeadlineMs = now + DELIVERY_WINDOW_MS;
        changed = true;
      } else if (st.state === "needsInput") {
        w.state = "pendingDelivery";
        w.outcome = "needsInput";
        w.detail = "目标会话正在等待交互回答，请读取并处理";
        w.deliverDeadlineMs = now + DELIVERY_WINDOW_MS;
        changed = true;
      } else if (st.state === "idle") {
        w.state = "pendingDelivery";
        w.outcome = "completed";
        w.detail = "";
        w.deliverDeadlineMs = now + DELIVERY_WINDOW_MS;
        changed = true;
      } else if (now >= w.expiresAtMs) {
        w.state = "pendingDelivery";
        w.outcome = "timedOut";
        w.detail = "监听已到期，目标仍在运行";
        w.deliverDeadlineMs = now + DELIVERY_WINDOW_MS;
        changed = true;
      }
    }

    // 2. Collect all recipient peerIds with due watch notices or mailbox items
    const recipients = new Set();
    for (const w of this.watches.values()) {
      if (w.state === "pendingDelivery") recipients.add(w.notifyPeerId);
    }
    for (const [toPeerId, arr] of this.mailboxes.entries()) {
      if (arr.length > 0) recipients.add(toPeerId);
    }

    for (const recipientId of recipients) {
      if (this.inFlightNotify.has(recipientId)) continue;
      const dueWatches = Array.from(this.watches.values()).filter(
        (w) => w.state === "pendingDelivery" && w.notifyPeerId === recipientId,
      );
      const dueMails = this.mailboxes.get(recipientId) || [];

      // Expire items past 6h delivery window
      const validWatches = [];
      for (const w of dueWatches) {
        if (w.deliverDeadlineMs && now > w.deliverDeadlineMs) {
          this.watches.delete(w.id);
          this.#recordUndeliverable({ kind: "watch", ...w }, "delivery_window_expired");
          changed = true;
        } else {
          validWatches.push(w);
        }
      }
      const validMails = [];
      for (const m of dueMails) {
        if (m.deliverDeadlineMs && now > m.deliverDeadlineMs) {
          this.#recordUndeliverable({ kind: "mailbox", ...m }, "delivery_window_expired");
          changed = true;
        } else {
          validMails.push(m);
        }
      }
      if (validMails.length !== dueMails.length) {
        if (validMails.length === 0) this.mailboxes.delete(recipientId);
        else this.mailboxes.set(recipientId, validMails);
      }

      if (validWatches.length === 0 && validMails.length === 0) continue;

      const recStatus = await getStatus(recipientId);
      if (recStatus.state === "notFound") {
        for (const w of validWatches) {
          this.watches.delete(w.id);
          this.#recordUndeliverable({ kind: "watch", ...w }, "recipient_not_found");
        }
        for (const m of validMails) {
          this.#recordUndeliverable({ kind: "mailbox", ...m }, "recipient_not_found");
        }
        this.mailboxes.delete(recipientId);
        changed = true;
        continue;
      }
      if (recStatus.state !== "idle") continue;

      // Coalesce all pending mailbox items + watch notices into ONE turn
      const sections = [];
      if (validMails.length > 0) {
        const mailLines = validMails.map((m) => {
          const agoSec = Math.max(1, Math.round((now - m.createdAtMs) / 1000));
          return `- [来自 ${m.fromPeerId} · ${agoSec}s 前]\n${m.text}`;
        });
        sections.push(
          `[agent-bridge mailbox] 你忙碌期间收到的消息（按时间顺序合并）：\n${mailLines.join("\n\n")}`,
        );
      }
      if (validWatches.length > 0) {
        const watchLines = validWatches.map(
          (w) =>
            `- [${w.targetTitle || w.targetPeerId}](peer://${w.targetPeerId}): ${w.outcome}${w.detail ? ` (${w.detail})` : ""}`,
        );
        sections.push(
          `[agent-bridge watch] 监听的会话已有结果，请先通过 read_session 读取对应会话最新内容后再继续任务：\n${watchLines.join("\n")}`,
        );
      }

      const combinedText = sections.join("\n\n");
      this.inFlightNotify.add(recipientId);
      try {
        const res = await this.deliverToPeer(recipientId, combinedText, {
          fromPeerId: "system:watch-mailbox",
          kind: "watch_mailbox_coalesced",
        });
        if (res.ok) {
          for (const w of validWatches) this.watches.delete(w.id);
          const remaining = (this.mailboxes.get(recipientId) || []).filter(
            (m) => !validMails.some((sent) => sent.id === m.id),
          );
          if (remaining.length === 0) this.mailboxes.delete(recipientId);
          else this.mailboxes.set(recipientId, remaining);

          // Register any post-delivery watches requested by mailbox senders
          for (const m of validMails) {
            if (m.watchAfterDelivery) {
              await this.registerWatch({
                targetPeerId: recipientId,
                notifyPeerId: m.watchAfterDelivery.notifyPeerId,
                timeoutMs: m.watchAfterDelivery.timeoutMs,
                allowIdleRegister: true,
              }).catch(() => {});
            }
          }
          changed = true;
        } else if (!res.busy && !res.notStarted) {
          // Uncertain or permanent failure: NEVER blindly re-deliver!
          const reason = res.uncertain ? "delivery_uncertain" : res.error || "delivery_failed";
          for (const w of validWatches) {
            this.watches.delete(w.id);
            this.#recordUndeliverable({ kind: "watch", ...w }, reason);
          }
          const remaining = (this.mailboxes.get(recipientId) || []).filter(
            (m) => !validMails.some((sent) => sent.id === m.id),
          );
          for (const m of validMails) {
            this.#recordUndeliverable({ kind: "mailbox", ...m }, reason);
          }
          if (remaining.length === 0) this.mailboxes.delete(recipientId);
          else this.mailboxes.set(recipientId, remaining);
          changed = true;
        }
      } finally {
        this.inFlightNotify.delete(recipientId);
      }
    }

    if (changed) {
      this.#save();
      this.onUpdate?.("watch_updated");
    }
    this.#ensureTimer();
  }
}
