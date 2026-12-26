#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
APP="$DIR/AgentBridgeHUD.app"
BIN="$APP/Contents/MacOS/AgentBridgeHUD"
RES="$APP/Contents/Resources"
ICON_PNG="$DIR/icon.png"
ROUNDED_PNG="$DIR/icon-rounded.png"
ICONSET="$DIR/AppIcon.iconset"

mkdir -p "$APP/Contents/MacOS" "$RES"

ICON_PLIST=""
if [ -f "$ICON_PNG" ]; then
  echo "Rounding icon to Apple macOS squircle with subtle shadow..."
  swift - "$ICON_PNG" "$ROUNDED_PNG" << 'SWIFT'
import AppKit
import CoreGraphics

let srcPath = CommandLine.arguments[1]
let dstPath = CommandLine.arguments[2]
guard let srcImg = NSImage(contentsOfFile: srcPath),
      let cgSrc = srcImg.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to load source icon\n", stderr)
    exit(1)
}

let canvas: CGFloat = 1024
let inset: CGFloat = 100
let rect = CGRect(x: inset, y: inset, width: canvas - inset * 2, height: canvas - inset * 2)
let radius: CGFloat = rect.width * 0.2237

guard let ctx = CGContext(
    data: nil,
    width: Int(canvas),
    height: Int(canvas),
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else { exit(1) }

ctx.clear(CGRect(x: 0, y: 0, width: canvas, height: canvas))

// Subtle macOS drop shadow
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 28, color: CGColor(gray: 0, alpha: 0.34))
let shadowPath = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
ctx.addPath(shadowPath)
ctx.setFillColor(CGColor(gray: 1, alpha: 1))
ctx.fillPath()
ctx.restoreGState()

// Clip to Apple squircle rounded rect and draw icon
ctx.saveGState()
let clipPath = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
ctx.addPath(clipPath)
ctx.clip()
ctx.interpolationQuality = .high
ctx.draw(cgSrc, in: rect)
ctx.restoreGState()

guard let outCG = ctx.makeImage() else { exit(1) }
let rep = NSBitmapImageRep(cgImage: outCG)
guard let pngData = rep.representation(using: .png, properties: [:]) else { exit(1) }
try pngData.write(to: URL(fileURLWithPath: dstPath))
SWIFT

  echo "Generating macOS AppIcon.icns..."
  rm -rf "$ICONSET"
  mkdir -p "$ICONSET"
  for sz in 16 32 64 128 256 512; do
    sips -z $sz $sz "$ROUNDED_PNG" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
    sz2=$((sz * 2))
    sips -z $sz2 $sz2 "$ROUNDED_PNG" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$RES/AppIcon.icns"
  rm -rf "$ICONSET" "$ROUNDED_PNG"
  ICON_PLIST="  <key>CFBundleIconFile</key>
  <string>AppIcon</string>"
fi

cat > "$APP/Contents/Info.plist" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>AgentBridgeHUD</string>
  <key>CFBundleIdentifier</key>
  <string>local.agent-bridge.hud</string>
  <key>CFBundleName</key>
  <string>Agent Bridge</string>
  <key>CFBundleVersion</key>
  <string>0.4.1</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>Agent Bridge 需要使用麦克风进行原生语音输入</string>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>Agent Bridge 使用 macOS 原生语音识别将语音实时转为文字</string>
${ICON_PLIST}
</dict>
</plist>
EOF

# Bundle official Codex & Antigravity avatar icons for the Notch dual-capsule HUD
AVATAR_DIR="$DIR/../../web/public/avatars"
if [ -f "$AVATAR_DIR/codex.png" ]; then cp "$AVATAR_DIR/codex.png" "$RES/codex.png"; fi
if [ -f "$AVATAR_DIR/antigravity.png" ]; then cp "$AVATAR_DIR/antigravity.png" "$RES/antigravity.png"; fi

echo "Compiling native macOS Notch dual-capsule HUD..."
swiftc -O -framework AppKit -framework AVFoundation -framework Carbon -framework Speech -framework SwiftUI -framework WebKit "$DIR/AgentBridgeHUD.swift" -o "$BIN"
touch "$APP"
echo "Built: $APP"
