export interface AgentBrand {
  id: string;
  name: string;
  shortName: string;
  avatar?: string;
  bubbleBg: string;
  bubbleBorder: string;
  dotColor: string;
  fallbackGlyph: string;
}

/**
 * Single declarative registry for all agent identities.
 * To add a new AI in the future (e.g., claude, cursor, opencode):
 *   1. Drop its icon into `web/public/avatars/<id>.png`
 *   2. Add one entry below (or rely on the automatic fallback)
 */
export const AGENT_REGISTRY: Record<string, AgentBrand> = {
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    shortName: "Agy",
    avatar: "/avatars/antigravity.png",
    bubbleBg: "var(--msg-agy-bg)",
    bubbleBorder: "var(--msg-agy-border)",
    dotColor: "var(--accent-ink)",
    fallbackGlyph: "A",
  },
  codex: {
    id: "codex",
    name: "Codex",
    shortName: "Cdx",
    avatar: "/avatars/codex.png",
    bubbleBg: "var(--msg-codex-bg)",
    bubbleBorder: "var(--msg-codex-border)",
    dotColor: "var(--ink)",
    fallbackGlyph: "C",
  },
};

export function getAgentBrand(clientOrSender?: string): AgentBrand {
  const key = String(clientOrSender || "").toLowerCase();
  if (AGENT_REGISTRY[key]) return AGENT_REGISTRY[key];
  const label = clientOrSender ? clientOrSender.charAt(0).toUpperCase() + clientOrSender.slice(1) : "Agent";
  return {
    id: key || "agent",
    name: label,
    shortName: label.slice(0, 3),
    bubbleBg: "var(--bg-sidebar)",
    bubbleBorder: "var(--border)",
    dotColor: "var(--ink)",
    fallbackGlyph: label.charAt(0) || "A",
  };
}
