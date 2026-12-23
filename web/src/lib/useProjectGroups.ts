"use client";

import { useEffect, useMemo, useState } from "react";
import type { BridgePeer, BridgeRoom, WorkspacePrefs } from "./types";
import { searchHistoryPeers } from "./api";

export type UnifiedEntry =
  | { kind: "room"; room: BridgeRoom; itemKey: string; sortMs: number }
  | { kind: "peer"; peer: BridgePeer; itemKey: string; sortMs: number };

export interface ProjectGroup {
  entries: UnifiedEntry[];
  cwd: string;
  projectId: string;
  latestMs: number;
}

interface UseProjectGroupsParams {
  rooms: BridgeRoom[];
  peers: BridgePeer[];
  workspacePrefs: WorkspacePrefs;
  filter: "all" | "rooms" | "antigravity" | "codex";
  query: string;
  showArchived: boolean;
}

/**
 * Shared project grouping, workspace preference filtering, and debounced full-DB
 * history search used by both desktop `Sidebar` and mobile `MobileHome`.
 */
export function useProjectGroups({
  rooms,
  peers,
  workspacePrefs,
  filter,
  query,
  showArchived,
}: UseProjectGroupsParams) {
  const [remoteHits, setRemoteHits] = useState<BridgePeer[]>([]);
  const [searchingRemote, setSearchingRemote] = useState(false);

  const sq = query.trim().toLowerCase();

  const hiddenSet = useMemo(
    () => new Set(workspacePrefs.hiddenProjects || []),
    [workspacePrefs.hiddenProjects],
  );
  const pinnedProjSet = useMemo(
    () => new Set(workspacePrefs.pinnedProjects || []),
    [workspacePrefs.pinnedProjects],
  );
  const pinnedItemSet = useMemo(
    () => new Set(workspacePrefs.pinnedItems || []),
    [workspacePrefs.pinnedItems],
  );
  const archivedItemSet = useMemo(
    () => new Set(workspacePrefs.archivedItems || []),
    [workspacePrefs.archivedItems],
  );

  // Debounced full-DB search so older historical sessions beyond the recent 80 are always findable
  useEffect(() => {
    if (!sq) {
      setRemoteHits([]);
      setSearchingRemote(false);
      return;
    }
    let alive = true;
    setSearchingRemote(true);
    const timer = setTimeout(async () => {
      try {
        const found = await searchHistoryPeers(sq);
        if (alive) setRemoteHits(found);
      } catch {
        if (alive) setRemoteHits([]);
      } finally {
        if (alive) setSearchingRemote(false);
      }
    }, 240);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [sq]);

  const mergedPeers = useMemo(() => {
    if (!sq || remoteHits.length === 0) return peers;
    const seen = new Set(peers.map((p) => p.id));
    const extras = remoteHits.filter((p) => !seen.has(p.id));
    return extras.length > 0 ? [...peers, ...extras] : peers;
  }, [peers, remoteHits, sq]);

  const archivedCount = useMemo(() => {
    let n = 0;
    for (const r of rooms) if (archivedItemSet.has(`room:${r.id}`)) n += 1;
    for (const p of peers) if (archivedItemSet.has(`peer:${p.id}`)) n += 1;
    return n;
  }, [rooms, peers, archivedItemSet]);

  const projectGroups = useMemo(() => {
    const map = new Map<string, ProjectGroup>();

    const ensure = (proj: string, cwd?: string, projectId?: string) => {
      const key = proj || "未归类项目";
      if (!map.has(key)) {
        map.set(key, { entries: [], cwd: cwd || "", projectId: projectId || "", latestMs: 0 });
      }
      const g = map.get(key)!;
      if (!g.cwd && cwd) g.cwd = cwd;
      if (!g.projectId && projectId) g.projectId = projectId;
      return g;
    };

    if (filter === "all" || filter === "rooms") {
      for (const r of rooms) {
        const itemKey = `room:${r.id}`;
        const isArch = archivedItemSet.has(itemKey);
        if (showArchived ? !isArch : isArch) continue;
        const proj = r.project || "未归类项目";
        if (!sq && !showArchived && hiddenSet.has(proj)) continue;
        if (
          sq &&
          !(r.title || "").toLowerCase().includes(sq) &&
          !proj.toLowerCase().includes(sq)
        ) {
          continue;
        }
        const g = ensure(proj, r.cwd);
        const ms = r.updatedAtMs || r.createdAtMs || 0;
        g.entries.push({ kind: "room", room: r, itemKey, sortMs: ms });
        if (ms > g.latestMs) g.latestMs = ms;
      }
    }

    if (filter !== "rooms") {
      for (const p of mergedPeers) {
        if (filter !== "all" && p.client !== filter) continue;
        const itemKey = `peer:${p.id}`;
        const isArch = archivedItemSet.has(itemKey) || Boolean(p.archived);
        if (showArchived ? !isArch : isArch && !sq) continue;
        const proj = p.project || "未归类项目";
        if (!sq && !showArchived && hiddenSet.has(proj)) continue;
        if (
          sq &&
          !(p.title || "").toLowerCase().includes(sq) &&
          !proj.toLowerCase().includes(sq) &&
          !(p.cwd || "").toLowerCase().includes(sq)
        ) {
          continue;
        }
        const g = ensure(proj, p.cwd, p.projectId);
        const ms = p.lastSeenMs || 0;
        g.entries.push({ kind: "peer", peer: p, itemKey, sortMs: ms });
        if (ms > g.latestMs) g.latestMs = ms;
      }
    }

    // Within each folder: Pinned items first, then Live Rooms, then recency
    return Array.from(map.entries())
      .map(([proj, g]) => {
        g.entries.sort((a, b) => {
          const ap = pinnedItemSet.has(a.itemKey) ? 1 : 0;
          const bp = pinnedItemSet.has(b.itemKey) ? 1 : 0;
          if (ap !== bp) return bp - ap;
          if (a.kind !== b.kind) return a.kind === "room" ? -1 : 1;
          return b.sortMs - a.sortMs;
        });
        return [proj, g] as const;
      })
      .sort((a, b) => {
        const aPin = pinnedProjSet.has(a[0]) ? 1 : 0;
        const bPin = pinnedProjSet.has(b[0]) ? 1 : 0;
        if (aPin !== bPin) return bPin - aPin;
        const aHasRoom = a[1].entries.some((e) => e.kind === "room");
        const bHasRoom = b[1].entries.some((e) => e.kind === "room");
        if (aHasRoom !== bHasRoom) return aHasRoom ? -1 : 1;
        return b[1].latestMs - a[1].latestMs;
      });
  }, [
    rooms,
    mergedPeers,
    filter,
    sq,
    showArchived,
    hiddenSet,
    pinnedProjSet,
    pinnedItemSet,
    archivedItemSet,
  ]);

  return {
    sq,
    searchingRemote,
    hiddenSet,
    pinnedProjSet,
    pinnedItemSet,
    archivedItemSet,
    archivedCount,
    projectGroups,
  };
}
