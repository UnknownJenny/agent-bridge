#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import crypto from "node:crypto";

const BRIDGE_URL =
  process.env.AGENT_BRIDGE_URL || "http://127.0.0.1:4789";
const CLIENT_HINT = process.env.AGENT_BRIDGE_CLIENT || "";
const FALLBACK_SESSION_ID = `local-${crypto.randomBytes(3).toString("hex")}`;

function parseTurnMeta(raw) {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === "object" ? raw : null;
}

function firstString(obj, keys) {
  if (!obj) return null;
  for (const k of keys) {
    if (typeof obj[k] === "string" && obj[k]) return obj[k];
  }
  return null;
}

/**
 * Identify calling peer from MCP request `_meta` (Codex or Antigravity).
 */
function identifyCaller(meta) {
  const turn = parseTurnMeta(meta?.["x-codex-turn-metadata"]);
  const explicitCodex =
    (typeof turn?.thread_id === "string" && turn.thread_id
      ? turn.thread_id
      : null) ||
    firstString(meta, [
      "openai/threadId",
      "openai/thread_id",
      "codexThreadId",
      "codex_thread_id",
    ]);
  if (explicitCodex) {
    return {
      client: "codex",
      sessionId: explicitCodex,
      peerId: `codex:${explicitCodex}`,
    };
  }

  const agyConv = meta?.["antigravity.google/conversation_id"];
  if (typeof agyConv === "string" && agyConv) {
    return {
      client: "antigravity",
      sessionId: agyConv,
      peerId: `antigravity:${agyConv}`,
    };
  }

  const genericThread = firstString(meta, ["threadId", "thread_id"]);
  if (genericThread) {
    const client = CLIENT_HINT || "codex";
    return {
      client,
      sessionId: genericThread,
      peerId: `${client}:${genericThread}`,
    };
  }

  const client = CLIENT_HINT || "unknown";
  return {
    client,
    sessionId: FALLBACK_SESSION_ID,
    peerId: `${client}:${FALLBACK_SESSION_ID}`,
  };
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(`${BRIDGE_URL}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
  } catch (err) {
    throw new Error(
      `Cannot connect to agent-bridge server at ${BRIDGE_URL}. Start it with: npm run server (${err.message})`,
    );
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}: ${text}`);
  }
  return data;
}

const server = new Server(
  { name: "agent-bridge", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_peers",
      description:
        "List active and discovered local Agent sessions (Codex and Antigravity), their capabilities (such as computer-use), and the currently active collaboration mode.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: "list_modes",
      description:
        "List available collaboration mode templates (e.g. free, delegate, review, split, debate) and show which mode is currently selected in the HUD.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: "register_peer",
      description:
        "Register or update this session's friendly title, working directory, or advertised capabilities.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short human-readable session title." },
          cwd: { type: "string", description: "Current project directory." },
          capabilities: {
            type: "array",
            items: { type: "string" },
            description: "List of capabilities this session offers (e.g. ['computer-use']).",
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: "send_message",
      description:
        "Send a message or delegate a task to another local agent session (e.g. Codex or Antigravity). For Codex targets, Agent Bridge automatically queues the message into the Codex thread via Codex's shared queue. If the active mode or HUD requires approval, the message waits for the user to approve in the floating HUD popup—do not re-send. Use reply_to to answer a message you received. After sending a request that expects a reply, call get_replies to pick up the answer.",
      inputSchema: {
        type: "object",
        properties: {
          to: {
            type: "string",
            description:
              "Recipient peer id from list_peers (e.g. 'codex:<threadId>'), or shorthand 'codex' / 'antigravity'. Optional when reply_to is set.",
          },
          text: {
            type: "string",
            description: "The full message, task specification, or reply.",
          },
          reply_to: {
            type: "string",
            description: "Message ID you are replying to.",
          },
          mode_id: {
            type: "string",
            description:
              "Optional collaboration mode override (free, delegate, review, split, debate). Defaults to the HUD's currently selected mode.",
          },
          require_reply: {
            type: "boolean",
            description: "Whether to ask the recipient to reply via send_message (default true for new messages, false for replies).",
          },
          mailbox: {
            type: "boolean",
            description:
              "If true, queue the message in the recipient's mailbox when busy and auto-deliver coalesced once idle (non-blocking).",
          },
          watch: {
            type: "boolean",
            description:
              "If true, register a one-shot async watch so you are automatically notified once the recipient finishes or needs input.",
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    {
      name: "watch_peer",
      description:
        "Register a one-shot non-blocking watch on another session. You can finish your current turn immediately; Agent Bridge will notify you once the target finishes or needs user input.",
      inputSchema: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Target peer id (e.g. 'codex:<threadId>' or 'antigravity:<id>').",
          },
          timeout_ms: {
            type: "integer",
            minimum: 5000,
            maximum: 21600000,
            description: "Optional watch timeout in milliseconds (default 29 minutes).",
          },
        },
        required: ["target"],
        additionalProperties: false,
      },
    },
    {
      name: "unwatch_peer",
      description: "Cancel active watches notifying this session (all or for a specific target/watch_id).",
      inputSchema: {
        type: "object",
        properties: {
          watch_id: { type: "string", description: "Specific watch ID to remove." },
          target: { type: "string", description: "Optional target peer id to unwatch." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "list_watches",
      description: "List active async watches, queued mailbox items, and recent undeliverable notices for this session.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: "read_session",
      description:
        "Read the latest user and assistant turns directly from any local Codex or Antigravity session (by peer id, sessionId, project name, or title keyword). Use this whenever the user says 'read what Codex just said' or wants you to inspect another session's latest conclusion without asking that session to forward it manually.",
      inputSchema: {
        type: "object",
        properties: {
          session: {
            type: "string",
            description:
              "Peer id from list_peers (e.g. 'codex:<threadId>' or 'antigravity:<id>'), or a project/title keyword, or 'codex' / 'antigravity' for the most recent session.",
          },
          turns: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            description: "How many recent turns to return (default 6).",
          },
        },
        required: ["session"],
        additionalProperties: false,
      },
    },
    {
      name: "get_replies",
      description:
        "Read replies to a message you sent (pass reply_to) or unread inbox messages addressed to this session. Supports long-polling with wait (0-30 seconds).",
      inputSchema: {
        type: "object",
        properties: {
          reply_to: {
            type: "string",
            description: "The message ID returned by send_message.",
          },
          wait: {
            type: "integer",
            minimum: 0,
            maximum: 30,
            description: "Seconds to wait for a new reply (default 15, max 30).",
          },
          again: {
            type: "boolean",
            description: "If true, include replies that were already read earlier.",
          },
        },
        additionalProperties: false,
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  // Hard guard: inside an auto-relay Live Room the room itself forwards replies, so
  // cross-session tools would double-dispatch and can block for minutes.
  if (
    process.env.AGENT_BRIDGE_IN_ROOM === "1" &&
    [
      "send_message",
      "get_replies",
      "list_peers",
      "read_session",
      "watch_peer",
      "unwatch_peer",
      "list_watches",
    ].includes(name)
  ) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text:
            "当前会话运行在「双端畅聊室」内，系统会自动把你的回复转交给另一方，因此该工具已被禁用。" +
            "请直接把完整回复写在正文里即可，不要再调用跨会话工具。",
        },
      ],
    };
  }
  const caller = identifyCaller(request.params._meta);

  // Touch peer presence silently on every tool call
  api("/api/peers/register", {
    method: "POST",
    body: JSON.stringify({
      id: caller.peerId,
      client: caller.client,
      sessionId: caller.sessionId,
      state: "active",
    }),
  }).catch(() => {});

  try {
    if (name === "list_peers") {
      const state = await api("/api/state");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                self: caller.peerId,
                activeMode: {
                  id: state.activeMode.id,
                  name: state.activeMode.name,
                  requireApproval:
                    state.globalRequireApproval ||
                    state.activeMode.requireApproval,
                },
                peers: state.peers.map((p) => ({
                  ...p,
                  self: p.id === caller.peerId,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (name === "list_modes") {
      const data = await api("/api/modes");
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "register_peer") {
      const data = await api("/api/peers/register", {
        method: "POST",
        body: JSON.stringify({
          id: caller.peerId,
          client: caller.client,
          sessionId: caller.sessionId,
          title: args.title,
          cwd: args.cwd,
          capabilities: args.capabilities,
        }),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "send_message") {
      if (args.mailbox) {
        const data = await api("/api/mailbox/send", {
          method: "POST",
          body: JSON.stringify({
            from: caller.peerId,
            to: args.to,
            text: args.text,
            watch: Boolean(args.watch),
          }),
        });
        return {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        };
      }
      const data = await api("/api/messages/send", {
        method: "POST",
        body: JSON.stringify({
          from: caller.peerId,
          to: args.to,
          text: args.text,
          replyTo: args.reply_to,
          modeId: args.mode_id,
          requireReply: args.require_reply,
          watch: Boolean(args.watch),
        }),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "watch_peer") {
      const data = await api("/api/watches/register", {
        method: "POST",
        body: JSON.stringify({
          targetPeerId: args.target,
          notifyPeerId: caller.peerId,
          timeoutMs: args.timeout_ms,
        }),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "unwatch_peer") {
      const data = await api("/api/watches/unwatch", {
        method: "POST",
        body: JSON.stringify({
          watchId: args.watch_id || null,
          notifyPeerId: caller.peerId,
          targetPeerId: args.target || null,
        }),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "list_watches") {
      const data = await api(`/api/watches?notifyPeerId=${encodeURIComponent(caller.peerId)}`);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "read_session") {
      const turns = Math.min(20, Math.max(1, Number(args.turns || 6)));
      const data = await api(
        `/api/sessions/${encodeURIComponent(String(args.session || ""))}/transcript?turns=${turns}`,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    if (name === "get_replies") {
      const params = new URLSearchParams();
      params.set("forPeer", caller.peerId);
      if (args.reply_to) params.set("replyTo", String(args.reply_to));
      params.set(
        "wait",
        String(
          args.wait !== undefined ? Math.min(30, Math.max(0, Number(args.wait))) : 15,
        ),
      );
      if (args.again) params.set("again", "true");

      const data = await api(`/api/messages/replies?${params.toString()}`);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: `Error: ${err.message}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
