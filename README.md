# Agent Bridge

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

极简本地多 Agent 协作桥 + 双端畅聊室 + 远程移动工作台 + macOS 悬浮监控条，专为本地深度协作使用 **Antigravity (`agy`)** 与 **Codex** 设计。

> 当前版本：**`v0.4.1`** — 支持原生 Antigravity & Codex 原厂会话直连注入续聊、双端实时接力畅聊室、划词引用与独立侧边追问、原生 `/compact` 上下文压缩，以及 `agy` CLI 版本与 ACP 能力自动感知。

## 界面预览 (`v0.4.0`)

### 桌面端工作台（统一项目文件夹 · 思考与工具折叠 · 侧边追问 · 模型/档位与精确上下文环）
![Agent Bridge Desktop Workbench](docs/screenshots/desktop-workbench.png)

### 移动端自适应主页（局域网扫码 / 公网 Tunnel 远程直连）
<p align="center">
  <img src="docs/screenshots/mobile-home.png" alt="Agent Bridge Mobile Home" width="320" />
</p>

*(注：以上预览均使用本地演示数据渲染，不含真实会话内容。)*

## 核心能力

### 1. 原厂会话双端自动发现 & 原地直连注入
- **Antigravity 原厂直连**：自动发现 `~/.gemini/antigravity`（Desktop）与 `~/.gemini/antigravity-cli`（CLI）原生会话；发消息时通过 `agy acp --process-per-session --app-data-dir <原厂目录>` + `session/resume`（关闭 `session/new` 兜底）原地挂接续聊，直接写回同一份 `.pb` / `transcript.jsonl` / SQLite，**原厂对话完好保留且在 Antigravity App / CLI 内直接可见**；支持真流式输出、思考/工具卡片、中途「停止」及原厂运行中防冲突保护（HTTP 409）。
- **Codex 原厂直连**：自动发现 Codex 原厂线程（过滤 `subagent` / 内部 `exec` 噪声），支持队列投递（`thread/queue/add`）、原生归档/恢复/删除与协议唤起 Codex 桌面端。
- **统一跨会话能力**：`@` 跨会话引用上下文、默认 40 轮 + 分页加载更早历史、全库搜索、项目文件夹隐藏/置顶、会话重命名/归档与一键导出 Markdown。

### 2. 双端畅聊室（`⚡ Live Room`）
- 基于官方 `agy acp`（独立隔离目录 `--app-data-dir antigravity-agent-bridge --process-per-session`）与 `codex exec` / `resume`，实现真正的多轮全自动双向接力。
- 支持真流式输出、实时思考过程与工具调用折叠卡片（`ThinkingBlock`）、运行中人类实时插话、三向发言目标切换（双端接力 / 只对 Agy / 只对 Codex）、自然 `[DONE]` 收尾、暂停/继续接力、服务重启中断自动无痕续跑与回收站归档恢复。

### 3. 划词 Quote 引用 & 独立侧边追问（Side Threads）
- 聊天气泡内支持划词浮动工具栏（**引用** / **侧边追问**），完整打通 Antigravity 原生 `@[Quote]` 与输入框引用卡片管理。
- 右侧可拖拽调宽的 **侧边追问面板** 与主对话上下文隔离，支持任选 Agy / Codex 追问并一键将结论 **带回主对话**。

### 4. 统一模型 / 思考档位 / 上下文与 `/compact` 控制
- 实时读取 `agy acp` `configOptions` 与 `~/.codex/models_cache.json` / `config.toml`，在输入框与侧边追问统一提供 **模型 / 思考档位 / 执行模式** 切换。
- 精确展示真实**单次调用**上下文窗口占用环形指示器；全面打通畅聊室、侧边追问、Codex 原厂与 Antigravity 原厂的原生 **`/compact` 上下文压缩** 及 **`/` 斜杠命令菜单**。

### 5. `agy` CLI 版本与 ACP 能力自动感知
- 自动探测并持久化本地 `agy` CLI 版本、changelog 摘要及完整 ACP 能力清单（`session.list / load / resume / fork`、`prompt.*`、`antigravity.*`）。
- 升级或上游开放新 ACP 能力时自动计算 diff 并在右侧 `···` 抽屉高亮提示，支持本机一键「探测能力」与「检查更新 agy」。

### 6. 远程移动访问、防休眠与 macOS 悬浮 HUD
- **双模式远程直连**：支持局域网 / Wi-Fi / VPN 离线扫码直连，以及一键开启 **Cloudflare Quick Tunnel** 跨网公网访问（带临时令牌鉴权与限流保护）。
- **全局防止 Mac 休眠**：独立 `caffeinate -i` 开关，局域网与公网远程访问共享生效。
- **macOS 原生悬浮 HUD App**：SwiftUI 毛玻璃置顶悬浮条 + 菜单栏 `⚡Bridge` + 内嵌工作台窗口 + 全局审批快捷开关。

## 目录结构

```text
agent-bridge/
├── server/
│   ├── index.mjs               # 本地 HTTP + SSE 中心服务（默认 0.0.0.0:4789）
│   ├── acp-room.mjs            # 双端畅聊室与 AgyAcpPeer 引擎（agy acp ↔ codex exec）
│   ├── antigravity-driver.mjs  # Antigravity 原厂双目录发现、ACP 原地注入、流式与 /compact
│   ├── codex-driver.mjs        # Codex 原厂会话发现、队列投递、原生归档/删除与 /compact
│   ├── side-thread.mjs         # 独立侧边追问会话管理引擎
│   ├── model-catalog.mjs       # 实时模型 / 思考档位 / 执行模式 / 斜杠命令目录
│   ├── agy-runtime.mjs         # agy CLI 版本、ACP 能力 diff 与一键更新感知
│   ├── tunnel.mjs              # Cloudflare Quick Tunnel 公网隧道与令牌鉴权
│   ├── modes.mjs               # modes/*.md 热加载协作模式
│   └── doctor.mjs              # 端到端环境与 ACP 能力自检（npm run doctor）
├── mcp-relay/
│   └── index.mjs               # 超薄 stdio MCP 转发层（畅聊室内自动硬拦截防死循环）
├── modes/                      # 可自定义的热加载协作模式（free / delegate / review / split / debate）
├── web/                        # Next.js 15 (output: 'export') + Tailwind 极简工作台前端
├── hud/
│   └── macos/                  # 原生 macOS 悬浮 HUD App 源码与打包脚本
├── skills/agent-bridge/        # 跨 Agent 协作路由 Skill
├── scripts/safe-restart.mjs    # 安全重启守卫（等待运行中畅聊室结束后再重启）
└── test/                       # 端到端回归测试（npm test）
```

## 快速启动

环境要求：macOS、Node.js `>= 22`（用到内置 `node:sqlite`）、官方 `codex` CLI 与 `agy` CLI。

```bash
npm install

# 1. 构建 Next.js 静态前端（输出到 web/out/，由 server/index.mjs 托管，零额外进程）
npm --prefix web install && npm run web:build

# 2. 环境自检（校验 Node / agy 版本与 ACP 能力 / codex 真实问答）
npm run doctor

# 3. 启动本地中心服务（安全重启可用 npm run server:restart）
npm run server

# 4. （可选）编译并打开 macOS 原生悬浮监控条
npm run hud:build
npm run hud:open

# 5. 运行测试套件
npm test
```

## 接入 Antigravity 与 Codex

将下方 `<PATH_TO_AGENT_BRIDGE>` 替换为你本机的仓库绝对路径：

### Antigravity (`~/.gemini/config/mcp_config.json`)
```json
{
  "mcpServers": {
    "agent-bridge": {
      "command": "node",
      "args": ["<PATH_TO_AGENT_BRIDGE>/mcp-relay/index.mjs"],
      "env": {
        "AGENT_BRIDGE_CLIENT": "antigravity"
      }
    }
  }
}
```

### Codex (`~/.codex/config.toml`)
```toml
[mcp_servers.agent-bridge]
command = "node"
args = ["<PATH_TO_AGENT_BRIDGE>/mcp-relay/index.mjs"]

[mcp_servers.agent-bridge.env]
AGENT_BRIDGE_CLIENT = "codex"
```

### 安装共享路由 Skill（可选）
```bash
mkdir -p ~/.agents/skills ~/.codex/skills
ln -sfn "<PATH_TO_AGENT_BRIDGE>/skills/agent-bridge" ~/.agents/skills/agent-bridge
ln -sfn "<PATH_TO_AGENT_BRIDGE>/skills/agent-bridge" ~/.codex/skills/agent-bridge
```

## License

本项目基于 [MIT License](LICENSE) 开源。你可以自由使用、修改、分发和用于商业用途，仅需保留原版权与许可声明。

### Codex 原厂历史操作

原厂 Codex 会话的详情菜单提供「读取原厂轮次」「创建分支」「回退到此轮之前」。
分叉调用 App Server `thread/fork`，支持按轮次分叉，并禁止自动延续目标任务。
回退调用 `thread/revert`，必须二次确认；仅改变模型历史，不撤销文件改动。
运行中或被其他进程占用的会话拒绝操作，旧格式历史的限制由原厂返回，不做本地假回退。
畅聊室目前仍为「排队追加」，等待当前轮结束后发送，不等同于原厂 `turn/steer`。
协议回归检查：`node test/native-history.test.mjs`；该检查使用模拟 RPC，不修改真实会话。

历史操作通过 `server/native-history.mjs` 统一分发，界面按能力清单展示按钮。
Agy 使用原厂 ACP `session/fork` 从末尾创建分支，复用原会话的数据来源，不重放提示词；
当前适配器尚未开放 Agy 的指定消息位置分叉或原地回退。Codex 和 Agy 共用会话详情中的操作组件。

分支与历史面板打开即加载原厂轮次，分页按轮次 ID 去重。创建分支后自动切换到新会话，
回退成功后立即重读当前对话。若原厂操作已成功但页面刷新失败，会保留成功提示与分支 ID，避免重复提交。
