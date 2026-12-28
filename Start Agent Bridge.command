#!/bin/zsh
# Agent Bridge — 统一一键启动脚本（源码 clone 双击即用，并与 macOS launchd 开机常驻服务完全统一）
set -euo pipefail

ROOT="${0:A:h}"
cd "$ROOT"

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
  source "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未找到 Node.js（需要 Node.js 20+）。请先安装 Node.js 后重试。"
  exit 1
fi

NODE_BIN="$(command -v node)"
DATA_DIR="${AGENT_BRIDGE_DATA_DIR:-$HOME/.agent-bridge}"
LABEL="local.agent-bridge.server"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
URL="http://127.0.0.1:4789"

mkdir -p "$DATA_DIR" "$HOME/Library/LaunchAgents"

# 1. 首次 clone 自动补齐依赖、构建前端与原生 macOS HUD
if [[ ! -d "$ROOT/node_modules" ]]; then
  echo "📦 首次运行：安装服务端依赖..."
  npm ci || npm install
fi

if [[ ! -f "$ROOT/web/out/index.html" ]]; then
  echo "🎨 首次运行：构建 Web 工作台..."
  npm --prefix web ci || npm --prefix web install
  npm run web:build
fi

if [[ ! -d "$ROOT/hud/macos/AgentBridgeHUD.app" ]] && command -v swiftc >/dev/null 2>&1; then
  echo "🍎 首次运行：编译 macOS 原生悬浮球与工作台 App..."
  bash "$ROOT/hud/macos/build.sh"
fi

# 2. 统一写入 / 复用与 DMG 安装包完全一致的 launchd 常驻服务 (local.agent-bridge.server)
ensure_launchd_service() {
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${ROOT}/server/index.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ROOT}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${PATH}</string>
    <key>HOME</key>
    <string>${HOME}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${DATA_DIR}/server.log</string>
  <key>StandardErrorPath</key>
  <string>${DATA_DIR}/server.err.log</string>
</dict>
</plist>
EOF
  local uid
  uid="$(id -u)"
  launchctl bootout "gui/${uid}/${LABEL}" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/${uid}" "$PLIST"
}

if ! curl -fsS "${URL}/api/state" >/dev/null 2>&1; then
  echo "🚀 启动 Agent Bridge 后台常驻服务 (${LABEL})..."
  ensure_launchd_service
  for _ in {1..20}; do
    if curl -fsS "${URL}/api/state" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
else
  echo "✅ 检测到 Agent Bridge 服务已在运行 (${URL})"
fi

if ! curl -fsS "${URL}/api/state" >/dev/null 2>&1; then
  echo "❌ 服务启动超时，请查看日志: ${DATA_DIR}/server.err.log"
  exit 1
fi

# 3. 唤起原生 macOS App（含悬浮球/刘海挂件）；若未编译则直接打开浏览器
if [[ -d "$ROOT/hud/macos/AgentBridgeHUD.app" ]]; then
  echo "✨ 打开 Agent Bridge 桌面应用..."
  open "$ROOT/hud/macos/AgentBridgeHUD.app"
fi
open "${URL}/"
echo "🎉 Agent Bridge 已就绪：${URL}/"
