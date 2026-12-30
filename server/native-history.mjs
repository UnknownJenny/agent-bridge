import { getDriver } from "./drivers/index.mjs";

// One contract for the UI. Provider-specific wire formats stay inside registered drivers.
export async function nativeHistoryRequest(peer, action, options = {}) {
  const driver = getDriver(peer?.client);
  const adapter = driver?.history || null;
  if (!adapter) return { ok: false, error: "该会话尚无原厂历史适配器" };
  if (action === "capabilities") return { ok: true, capabilities: adapter.capabilities };
  if (!Object.hasOwn(adapter.capabilities, action) || !adapter.capabilities[action]) {
    return { ok: false, error: "该原厂适配器不支持此操作" };
  }
  if (options.beforeTurnId && !adapter.capabilities.forkAtTurn && action === "fork") {
    return { ok: false, error: "该适配器尚未支持按轮次分叉" };
  }
  if (action === "revert" && options.confirm !== true) {
    return { ok: false, error: "回退需要明确确认" };
  }
  const result = await adapter.request(peer, action, options);
  if (result.ok && action === "fork") {
    if (!result.thread?.id) return { ok: false, error: "原厂未返回分支 ID，请刷新后确认状态" };
    return { ...result, sessionKey: `${peer.client}:${result.thread.id}` };
  }
  return result;
}
