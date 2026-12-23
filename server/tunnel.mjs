import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

export function findCloudflaredBinary() {
  const candidates = [
    process.env.CLOUDFLARED_BIN,
    "/opt/homebrew/bin/cloudflared",
    "/usr/local/bin/cloudflared",
    "/usr/bin/cloudflared",
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {}
  }
  return null;
}

function generateStrongToken() {
  // 128-bit URL-safe high-entropy secret (22 chars), freshly generated per tunnel session
  return crypto.randomBytes(16).toString("base64url");
}

/**
 * Manages an on-demand Cloudflare Quick Tunnel (`cloudflared tunnel --url ...`)
 * with per-session 128-bit auth token and optional macOS `caffeinate -i` anti-sleep.
 */
export class TunnelManager {
  constructor({ port, onUpdate }) {
    this.port = port;
    this.onUpdate = onUpdate;
    this.proc = null;
    this.status = "stopped"; // stopped | starting | running | error
    this.publicUrl = null;
    this.tunnelToken = null;
    this.startedAtMs = null;
    this.error = null;
    this.startPromise = null;
  }

  getToken() {
    return this.status === "running" && this.tunnelToken ? this.tunnelToken : null;
  }

  getStatus() {
    const bin = findCloudflaredBinary();
    return {
      installed: Boolean(bin),
      bin,
      status: this.status,
      publicUrl: this.publicUrl,
      tunnelToken: this.tunnelToken,
      fullUrl:
        this.publicUrl && this.tunnelToken
          ? `${this.publicUrl}/?token=${encodeURIComponent(this.tunnelToken)}`
          : null,
      startedAtMs: this.startedAtMs,
      error: this.error,
    };
  }

  rotateToken() {
    if (this.status !== "running") return null;
    this.tunnelToken = generateStrongToken();
    this.onUpdate?.("tunnel_updated");
    return this.getStatus();
  }

  start() {
    if (this.status === "running" && this.publicUrl) {
      return Promise.resolve(this.getStatus());
    }
    if (this.startPromise) return this.startPromise;

    const bin = findCloudflaredBinary();
    if (!bin) {
      this.status = "error";
      this.error = "本机尚未安装 cloudflared（可通过 brew install cloudflared 安装）";
      this.onUpdate?.("tunnel_updated");
      return Promise.reject(new Error(this.error));
    }

    this.status = "starting";
    this.publicUrl = null;
    this.tunnelToken = generateStrongToken();
    this.error = null;
    this.onUpdate?.("tunnel_updated");

    this.startPromise = new Promise((resolve, reject) => {
      let settled = false;
      let errTail = "";
      const args = [
        "tunnel",
        "--url",
        `http://127.0.0.1:${this.port}`,
        "--no-autoupdate",
        "--protocol",
        "http2",
      ];
      // Clear proxy env vars that might interfere with cloudflared edge dialing if needed?
      // Keep clean env, let cloudflared connect directly over HTTPS/HTTP2 edge.
      const env = { ...process.env };
      delete env.HTTP_PROXY;
      delete env.HTTPS_PROXY;
      delete env.http_proxy;
      delete env.https_proxy;
      delete env.ALL_PROXY;
      delete env.all_proxy;

      const child = spawn(bin, args, {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.proc = child;

      const finish = (ok, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.startPromise = null;
        if (ok) resolve(val);
        else reject(val);
      };

      const timer = setTimeout(() => {
        if (!settled) {
          this.stop();
          this.status = "error";
          this.error = `公网隧道启动超时（30s）：${errTail.trim().slice(-240) || "无法连接 Cloudflare 边缘节点"}`;
          this.onUpdate?.("tunnel_updated");
          finish(false, new Error(this.error));
        }
      }, 30000);

      const handleLine = (line) => {
        const text = String(line || "");
        const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (m && !this.publicUrl) {
          this.publicUrl = m[0];
          this.status = "running";
          this.startedAtMs = Date.now();
          this.error = null;
          this.onUpdate?.("tunnel_updated");
          finish(true, this.getStatus());
        }
      };

      const rlOut = readline.createInterface({ input: child.stdout });
      const rlErr = readline.createInterface({ input: child.stderr });
      rlOut.on("line", handleLine);
      rlErr.on("line", (line) => {
        errTail = (errTail + "\n" + line).slice(-800);
        handleLine(line);
      });

      child.on("error", (err) => {
        this.proc = null;
        this.publicUrl = null;
        this.tunnelToken = null;
        this.status = "error";
        this.error = `启动 cloudflared 失败：${err.message}`;
        this.onUpdate?.("tunnel_updated");
        finish(false, new Error(this.error));
      });

      child.on("exit", (code, signal) => {
        const wasExpectedStop = this.status === "stopped";
        if (this.proc === child) this.proc = null;
        this.publicUrl = null;
        this.tunnelToken = null;
        this.startedAtMs = null;
        if (!wasExpectedStop) {
          this.status = "error";
          if (signal === "SIGKILL" || code === 137) {
            this.error =
              "公网隧道被本机终端安全策略拦截终止（SIGKILL / 137）。当前 Mac 似乎为企业管控设备，禁止运行内网穿透工具；此开关仅适用于个人 Mac。";
          } else {
            this.error = `公网隧道已断开 (code=${code ?? signal})：${errTail.trim().slice(-200) || "请重试"}`;
          }
        }
        this.onUpdate?.("tunnel_updated");
        finish(false, new Error(this.error || "公网隧道已停止"));
      });
    });

    return this.startPromise;
  }

  stop() {
    this.status = "stopped";
    this.publicUrl = null;
    this.tunnelToken = null;
    this.startedAtMs = null;
    this.error = null;
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try {
        p.kill("SIGTERM");
      } catch {}
    }
    this.onUpdate?.("tunnel_updated");
    return this.getStatus();
  }
}
