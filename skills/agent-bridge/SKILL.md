---
name: agent-bridge
description: >-
  本地 Antigravity 与 Codex 跨 Agent 协作路由规则。当用户明确要求把消息、需求、方案或修改意见发给/转给/委派给本地的 Codex 或 Antigravity 会话，或要求两个 Agent 互相 Review、分工、PK、合作，或要求读取对方对话的最新结论/收取对方回复时必须使用本技能。仅在当前会话正常单聊、未要求联系另一个 Agent 时不要触发。
---

# Agent Bridge 跨 Agent 协作规则

当用户要求你与本地另一个 Agent（Codex 或 Antigravity）沟通、协作、派活（如调用 Codex 的 Computer Use）或读取对方结论时，**必须通过 `agent-bridge` MCP 工具完成**：

1. **禁止绕开通道**：
   - 用户要求“发给 / 转给 / 委派 / 通知 / 让对方 Review 或修改”时，**必须**调用 `agent-bridge` 的 `send_message`，**不要**用终端另起裸 `codex exec` / `agy -p`，也**不要**只读本地文件而不发消息给对方。
2. **精准定位目标会话**：
   - 如果消息上下文中已给出目标会话 `id=`（如 `codex:xxxx` 或 `antigravity:xxxx`），直接作为 `send_message` 的 `to` 参数使用。
   - 否则先调用 `list_peers`，按项目名或标题匹配最相关的已有会话，再发送。
3. **自动等回复与防重复**：
   - 发出需要对方答复的任务后，主动调用 `get_replies(reply_to="<msg_id>", wait=30)` 等待并收取回复。
   - 如果返回 `waitsForUser: true` 或 `waiting_approval`，说明正在等用户在悬浮窗审批，**不要重复发送**，只需告知用户在悬浮窗放行即可。
4. **单向读取对方最新结论**：
   - 如果用户只是说“把 Codex/Antigravity 刚才那个对话的结论读过来”，直接调用 `read_session(session="<id或关键词>")` 读取最新几轮内容即可，无需打扰对方。
5. **不打扰原则**：
   - 如果用户只是在当前对话中单聊、或仅仅 `@` 引用了另一个会话的上下文作为参考资料而**没有**要求你联系对方，请只在当前对话回答用户，**不要**主动给对方发消息。
