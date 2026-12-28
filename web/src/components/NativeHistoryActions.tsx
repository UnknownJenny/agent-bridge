"use client";
import { useEffect, useState } from "react";
import { postJson } from "@/lib/api";

type Turn = { id: string; status: string; items?: { type: string; content?: { text?: string }[] }[] };
export function NativeHistoryActions({ sessionKey, onToast, onChanged }: { sessionKey: string; onToast?: (text: string) => void; onChanged: (sessionKey?: string) => Promise<void> }) {
  const [capabilities, setCapabilities] = useState({ fork: false, turns: false, revert: false });
  const [turns, setTurns] = useState<Turn[]>([]);
  const [selected, setSelected] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const request = (body: Record<string, unknown>) => postJson(`/api/sessions/${encodeURIComponent(sessionKey)}/native-history`, body);
  async function load(more = false) {
    setBusy(true); setError("");
    try {
      const caps = await request({ action: "capabilities" }) as { capabilities: { fork: boolean; turns: boolean; revert: boolean } };
      setCapabilities(caps.capabilities);
      if (!caps.capabilities.turns) { setLoaded(true); return; }
      const data = await request({ action: "turns", ...(more && cursor ? { cursor } : {}) }) as { data: Turn[]; nextCursor?: string };
      setTurns(old => Array.from(new Map((more ? [...old, ...data.data] : data.data).map(t => [t.id, t])).values()));
      setCursor(data.nextCursor || null); setLoaded(true);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  async function act(action: "fork" | "revert") {
    setBusy(true); setError("");
    try {
      const result = await request({ action, ...(selected ? { beforeTurnId: selected } : {}), confirm: action === "revert" }) as { sessionKey?: string };
      setConfirming(false);
      if (action === "fork") onToast?.("已创建原厂分支");
      else { onToast?.("原厂上下文已回退；文件内容未改变"); setTurns([]); setLoaded(false); setSelected(""); }
      setLoaded(false);
      try { await onChanged(action === "fork" ? result.sessionKey : undefined); }
      catch { setError(`原厂操作已成功，但界面刷新失败。${result.sessionKey ? `新分支：${result.sessionKey}。` : ""}请刷新页面，不要重复提交。`); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const button = "rounded-lg border border-[var(--border)] px-3 py-2 disabled:opacity-40";
  return <section className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--bg-surface)] p-4 text-[12.5px] text-[var(--ink)]">
    <h3 className="font-semibold">分支与历史</h3>
    <p className="leading-relaxed text-[var(--ink-2)]">创建分支会保留原会话。回退仅改变模型上下文，文件内容保持原样。</p>
    {error && <button className={button} disabled={busy} onClick={() => load()}>重新读取</button>}
    {loaded && <>
      {!capabilities.turns && <p>当前适配器支持从末尾分叉，尚不支持轮次选择及原地回退。</p>}
      {capabilities.turns && <select aria-label="原厂历史操作起点" className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-2" disabled={busy} value={selected} onChange={e => { setSelected(e.target.value); setConfirming(false); }}>
        <option value="">从当前末尾分叉</option>
        {turns.filter(t => t.status !== "inProgress").map(t => <option key={t.id} value={t.id}>{t.items?.find(i => i.type === "userMessage")?.content?.map(c => c.text || "").join("").slice(0, 70) || t.id} · 在此轮之前</option>)}
      </select>}
      {cursor && <button className={button} disabled={busy} onClick={() => load(true)}>加载更早轮次</button>}
      <div className="flex gap-2"><button className={button} disabled={busy || !capabilities.fork} onClick={() => act("fork")}>创建分支</button>{capabilities.revert && <button className={button} disabled={busy || !selected} onClick={() => setConfirming(true)}>回退到此轮之前…</button>}</div>
      {confirming && <div role="alert" className="space-y-3 rounded-xl border border-[var(--danger)] p-3"><p>确认回退到所选轮之前？该轮及之后的模型历史将被移除。本操作不提供一键恢复。需要保留时先创建分支。</p><button className={button} disabled={busy} onClick={() => act("revert")}>确认回退上下文</button><button className={button} disabled={busy} onClick={() => setConfirming(false)}>取消</button></div>}
    </>}
    {busy && <p role="status">等待原厂接口…</p>}{error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
  </section>;
}
