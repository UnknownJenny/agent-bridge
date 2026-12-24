import AppKit
import QuartzCore
import SwiftUI
import WebKit

// MARK: - Models

struct BridgeMode: Decodable, Identifiable {
    let id: String
    let name: String
    let shortDesc: String?
    let requireApproval: Bool?
}

struct BridgePeer: Decodable, Identifiable {
    let id: String
    let client: String
    let sessionId: String
    let title: String?
    let project: String?
    let state: String?
    let lastSeenMs: Double?
}

struct BridgeRoom: Decodable, Identifiable {
    let id: String
    let title: String
    let status: String
    let turnCount: Int?
}

struct BridgeMessage: Decodable, Identifiable {
    let id: String
    let fromPeerId: String
    let toPeerId: String
    let text: String
    let status: String
    let approvalReason: String?
    let modeName: String?
}

struct QuotaWindow: Decodable, Identifiable {
    let id: String
    let label: String
    let fraction: Double?
    let percent: Int?
    let resetAtMs: Double?
    let expired: Bool?
}

struct AgentQuota: Decodable {
    let available: Bool
    let fraction: Double?
    let percent: Int?
    let resetAtMs: Double?
    let expired: Bool?
    let windows: [QuotaWindow]?
    let summary: String?
}

struct QuotaSnapshot: Decodable {
    let codex: AgentQuota?
    let antigravity: AgentQuota?
    let updatedAtMs: Double?
}

struct BridgeState: Decodable {
    let activeModeId: String
    let activeMode: BridgeMode
    let globalRequireApproval: Bool
    let modes: [BridgeMode]
    let peers: [BridgePeer]
    let rooms: [BridgeRoom]?
    let quota: QuotaSnapshot?
    let pendingApprovals: [BridgeMessage]
    let recentMessages: [BridgeMessage]
}

// MARK: - Store

@MainActor
final class BridgeStore: ObservableObject {
    @Published var state: BridgeState?
    @Published var connected: Bool = false
    @Published var popoverOpen: Bool = false
    @Published var refreshingQuota: Bool = false
    @Published var showBadges: Bool = true

    let baseURL = URL(string: ProcessInfo.processInfo.environment["AGENT_BRIDGE_URL"] ?? "http://127.0.0.1:4789")!
    private var timer: Timer?

    init() {
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
    }

    var codexRunningCount: Int {
        let peerRun = (state?.peers ?? []).filter { $0.client == "codex" && $0.state == "running" }.count
        let roomRun = (state?.rooms ?? []).filter { $0.status == "running" }.count
        return peerRun + roomRun
    }

    var agyRunningCount: Int {
        let peerRun = (state?.peers ?? []).filter { $0.client == "antigravity" && $0.state == "running" }.count
        let roomRun = (state?.rooms ?? []).filter { $0.status == "running" }.count
        return peerRun + roomRun
    }

    var pendingApprovalCount: Int {
        state?.pendingApprovals.count ?? 0
    }

    func badgeWidth(isAgy: Bool) -> CGFloat {
        if !connected { return 78 }
        if pendingApprovalCount > 0 { return 92 }
        let n = isAgy ? agyRunningCount : codexRunningCount
        return n >= 10 ? 92 : 84
    }

    func refresh() {
        let url = baseURL.appendingPathComponent("api/state")
        URLSession.shared.dataTask(with: url) { [weak self] data, _, err in
            guard let self else { return }
            if let data, err == nil, let decoded = try? JSONDecoder().decode(BridgeState.self, from: data) {
                Task { @MainActor in
                    let hadApprovals = (self.state?.pendingApprovals.count ?? 0) > 0
                    self.state = decoded
                    self.connected = true
                    if !hadApprovals && !decoded.pendingApprovals.isEmpty {
                        self.popoverOpen = true
                    }
                }
            } else {
                Task { @MainActor in
                    self.connected = false
                }
            }
        }.resume()
    }

    func refreshQuota() {
        guard !refreshingQuota else { return }
        refreshingQuota = true
        var req = URLRequest(url: baseURL.appendingPathComponent("api/quota/refresh"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data("{}".utf8)
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            Task { @MainActor in
                self?.refreshingQuota = false
                self?.refresh()
            }
        }.resume()
    }

    func setMode(_ modeId: String) {
        post(path: "api/mode", body: ["modeId": modeId])
    }

    func setGlobalApproval(_ enabled: Bool) {
        post(path: "api/mode", body: ["globalRequireApproval": enabled])
    }

    func decide(messageId: String, decision: String) {
        post(path: "api/approvals/\(messageId)/decide", body: ["decision": decision])
    }

    private func post(path: String, body: [String: Any]) {
        var req = URLRequest(url: baseURL.appendingPathComponent(path))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            Task { @MainActor in self?.refresh() }
        }.resume()
    }
}

// MARK: - Icons & Wave Animation

enum CapsuleIcons {
    static func load(_ name: String, fallbackSymbol: String) -> NSImage {
        if let path = Bundle.main.path(forResource: name, ofType: "png"),
           let img = NSImage(contentsOfFile: path) {
            return img
        }
        return NSImage(systemSymbolName: fallbackSymbol, accessibilityDescription: name) ?? NSImage()
    }

    static let codex = load("codex", fallbackSymbol: "chevron.left.forwardslash.chevron.right")
    static let antigravity = load("antigravity", fallbackSymbol: "sparkles")
}

/// 5-bar green sine wave; paused when idle (0 fps, zero CPU/battery overhead).
struct CodeWave: View {
    let moving: Bool

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: !moving)) { tick in
            let t = moving ? tick.date.timeIntervalSinceReferenceDate : 0
            HStack(spacing: 1.5) {
                ForEach(0..<5, id: \.self) { i in
                    let a = sin(t * 5.2 + Double(i) * 0.96)
                    let b = sin(t * 3.3 - Double(i) * 0.61)
                    Capsule()
                        .fill(Color(red: 0.45, green: 0.92, blue: 0.76))
                        .frame(width: 2, height: 3 + abs(a * 0.68 + b * 0.32) * 10.5)
                }
            }
            .frame(width: 17, height: 14)
        }
    }
}

func quotaColor(fraction: Double?, available: Bool) -> Color {
    guard available, let f = fraction else { return Color.white.opacity(0.38) }
    let pct = (f * 100).rounded()
    if pct < 10 { return Color(red: 1.0, green: 0.34, blue: 0.34) }
    if pct < 30 { return Color(red: 1.0, green: 0.68, blue: 0.20) }
    return Color(red: 0.24, green: 0.90, blue: 0.56)
}

func formatReset(_ ms: Double?) -> String {
    guard let ms, ms > 0 else { return "" }
    let d = Date(timeIntervalSince1970: ms / 1000.0)
    let fmt = DateFormatter()
    fmt.dateFormat = "MM/dd HH:mm"
    return fmt.string(from: d)
}

// MARK: - Notch Capsule Badge View

struct NotchCapsuleView: View {
    let isAgy: Bool
    @ObservedObject var store: BridgeStore
    var onTogglePopover: () -> Void
    var onLayoutChange: () -> Void

    private var quota: AgentQuota? {
        isAgy ? store.state?.quota?.antigravity : store.state?.quota?.codex
    }

    private var activeCount: Int {
        isAgy ? store.agyRunningCount : store.codexRunningCount
    }

    private var hasAlert: Bool {
        store.pendingApprovalCount > 0
    }

    private var fraction: Double {
        guard let q = quota, q.available, let f = q.fraction else { return 0 }
        return max(0.015, min(1, f))
    }

    private var ringColor: Color {
        quotaColor(fraction: quota?.fraction, available: quota?.available ?? false)
    }

    private var percentText: String {
        guard let q = quota, q.available, let p = q.percent else { return "—" }
        return "\(p)%"
    }

    private var tooltipText: String {
        let prefix = isAgy ? "Antigravity" : "Codex"
        if !store.connected { return "\(prefix) · 服务未连接" }
        var lines: [String] = []
        if hasAlert { lines.append("待审批 \(store.pendingApprovalCount) 条 · 点击查看") }
        if activeCount > 0 { lines.append("\(prefix) 运行中（\(activeCount)）") }
        if let summary = quota?.summary, !summary.isEmpty {
            lines.append("\(prefix) · \(summary)")
        } else {
            lines.append("\(prefix) · 额度读取中")
        }
        return lines.joined(separator: "\n")
    }

    var body: some View {
        let width = store.badgeWidth(isAgy: isAgy)
        HStack(alignment: .center, spacing: 0) {
            Image(nsImage: isAgy ? CapsuleIcons.antigravity : CapsuleIcons.codex)
                .renderingMode(.original)
                .resizable()
                .scaledToFit()
                .frame(width: 14, height: 14)
                .clipShape(RoundedRectangle(cornerRadius: 3.5, style: .continuous))

            Spacer(minLength: 3)

            Group {
                if !store.connected {
                    Text("离线")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundColor(Color(red: 1.0, green: 0.42, blue: 0.42))
                } else if hasAlert {
                    Text(store.pendingApprovalCount > 1 ? "\(store.pendingApprovalCount)待批" : "待审批")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundColor(Color(red: 1.0, green: 0.70, blue: 0.24))
                } else if activeCount > 0 {
                    HStack(alignment: .center, spacing: 3) {
                        CodeWave(moving: true)
                        Text("\(activeCount)")
                            .font(.system(size: 11, weight: .bold))
                            .monospacedDigit()
                            .foregroundColor(.white)
                    }
                } else {
                    Text(percentText)
                        .font(.system(size: 11.5, weight: .bold))
                        .monospacedDigit()
                        .foregroundColor((quota?.fraction ?? 1) < 0.3 ? ringColor : .white)
                }
            }
            .lineLimit(1)
            .fixedSize()

            Spacer(minLength: 3)

            // Persistent mini quota ring
            ZStack {
                Circle()
                    .stroke(Color.white.opacity(0.26), lineWidth: 2.0)
                Circle()
                    .trim(from: 0, to: (quota?.available ?? false) ? fraction : 0)
                    .stroke(ringColor, style: StrokeStyle(lineWidth: 2.0, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .animation(.easeOut(duration: 0.25), value: fraction)
            }
            .frame(width: 12.5, height: 12.5)
        }
        .padding(.horizontal, 7)
        .frame(width: width, height: 22)
        .background(Color.black.opacity(0.96), in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(
                    hasAlert ? Color(red: 1.0, green: 0.66, blue: 0.20) : Color.white.opacity(0.24),
                    lineWidth: 0.9
                )
        )
        .contentShape(Capsule())
        .onTapGesture { onTogglePopover() }
        .onChange(of: width) { _, _ in onLayoutChange() }
        .help(tooltipText)
    }
}

final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

// MARK: - Dropdown Quick Panel (below Notch)

struct VisualEffectBackground: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = .hudWindow
        view.blendingMode = .behindWindow
        view.state = .active
        view.appearance = NSAppearance(named: .darkAqua)
        view.wantsLayer = true
        return view
    }
    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}

struct QuotaMiniCard: View {
    let title: String
    let icon: NSImage
    let quota: AgentQuota?
    let activeCount: Int

    var body: some View {
        let color = quotaColor(fraction: quota?.fraction, available: quota?.available ?? false)
        let pct = (quota?.available == true && quota?.percent != nil) ? "\(quota!.percent!)%" : "—"
        let frac = (quota?.available == true && quota?.fraction != nil) ? max(0.02, min(1, quota!.fraction!)) : 0
        let subLabel: String = {
            if let resetMs = quota?.resetAtMs, resetMs > Date().timeIntervalSince1970 * 1000 {
                return "\(formatReset(resetMs)) 重置"
            }
            if quota?.available == true {
                return "额度正常"
            }
            return "等待刷新"
        }()

        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 6) {
                Image(nsImage: icon)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 15, height: 15)
                    .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if activeCount > 0 {
                    Text("\(activeCount) 运行")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(Color(red: 0.34, green: 0.94, blue: 0.68))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1.5)
                        .background(Color(red: 0.24, green: 0.90, blue: 0.56).opacity(0.16), in: Capsule())
                }
            }

            HStack(alignment: .center, spacing: 10) {
                ZStack {
                    Circle().stroke(Color.white.opacity(0.20), lineWidth: 3.0)
                    Circle()
                        .trim(from: 0, to: frac)
                        .stroke(color, style: StrokeStyle(lineWidth: 3.0, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 26, height: 26)

                VStack(alignment: .leading, spacing: 2) {
                    Text(pct)
                        .font(.system(size: 17, weight: .bold))
                        .monospacedDigit()
                        .foregroundColor(.white)
                        .lineLimit(1)
                    Text(subLabel)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundColor(Color.white.opacity(0.72))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.085))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.white.opacity(0.14), lineWidth: 0.8)
        )
    }
}

struct NotchPopoverView: View {
    @ObservedObject var store: BridgeStore
    var onOpenWorkbench: () -> Void
    var onOpenInBrowser: () -> Void
    var onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header
            HStack(alignment: .center, spacing: 8) {
                Text("Agent Bridge")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundColor(.white)
                HStack(spacing: 4) {
                    Circle()
                        .fill(store.connected ? Color(red: 0.24, green: 0.90, blue: 0.56) : Color(red: 1.0, green: 0.36, blue: 0.36))
                        .frame(width: 6.5, height: 6.5)
                    Text(store.connected ? "已连接" : "离线")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(store.connected ? Color(red: 0.65, green: 0.96, blue: 0.80) : Color(red: 1.0, green: 0.55, blue: 0.55))
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 2.5)
                .background(Color.white.opacity(0.09), in: Capsule())

                Spacer()

                Button {
                    store.refreshQuota()
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(.white.opacity(store.refreshingQuota ? 0.38 : 0.9))
                        .frame(width: 24, height: 24)
                        .background(Color.white.opacity(0.10), in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(store.refreshingQuota)
                .help("刷新 Codex 与 Agy 剩余额度（0 token）")

                Button { onClose() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundColor(.white.opacity(0.85))
                        .frame(width: 24, height: 24)
                        .background(Color.white.opacity(0.10), in: Circle())
                }
                .buttonStyle(.plain)
            }

            // Dual Quota Cards
            HStack(spacing: 10) {
                QuotaMiniCard(
                    title: "Codex",
                    icon: CapsuleIcons.codex,
                    quota: store.state?.quota?.codex,
                    activeCount: store.codexRunningCount
                )
                QuotaMiniCard(
                    title: "Antigravity",
                    icon: CapsuleIcons.antigravity,
                    quota: store.state?.quota?.antigravity,
                    activeCount: store.agyRunningCount
                )
            }

            // Pending Approvals (if any)
            if let approvals = store.state?.pendingApprovals, !approvals.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
                    Text("待人工放行 (\(approvals.count))")
                        .font(.system(size: 11.5, weight: .bold))
                        .foregroundColor(Color(red: 1.0, green: 0.72, blue: 0.26))
                    ScrollView {
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(approvals) { msg in
                                VStack(alignment: .leading, spacing: 6) {
                                    Text("\(msg.fromPeerId) → \(msg.toPeerId)")
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundColor(Color(red: 1.0, green: 0.78, blue: 0.38))
                                    Text(msg.text)
                                        .font(.system(size: 11.5))
                                        .foregroundColor(.white.opacity(0.95))
                                        .lineLimit(3)
                                    HStack(spacing: 8) {
                                        Spacer()
                                        Button("拒绝") { store.decide(messageId: msg.id, decision: "reject") }
                                            .buttonStyle(.plain)
                                            .font(.system(size: 11.5, weight: .semibold))
                                            .foregroundColor(Color(red: 1.0, green: 0.55, blue: 0.55))
                                            .padding(.horizontal, 12)
                                            .padding(.vertical, 5)
                                            .background(Color.red.opacity(0.20), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                        Button("放行") { store.decide(messageId: msg.id, decision: "approve") }
                                            .buttonStyle(.plain)
                                            .font(.system(size: 11.5, weight: .bold))
                                            .foregroundColor(.black)
                                            .padding(.horizontal, 12)
                                            .padding(.vertical, 5)
                                            .background(Color(red: 0.28, green: 0.90, blue: 0.58), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                                    }
                                }
                                .padding(10)
                                .background(Color.orange.opacity(0.16))
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(Color.orange.opacity(0.4), lineWidth: 0.8)
                                )
                            }
                        }
                    }
                    .frame(maxHeight: 148)
                }
            }

            // Mode Selector & Global Approval Row
            if let st = store.state {
                VStack(alignment: .leading, spacing: 9) {
                    HStack(spacing: 5) {
                        ForEach(st.modes) { mode in
                            let active = mode.id == st.activeModeId
                            Button {
                                store.setMode(mode.id)
                            } label: {
                                Text(mode.name)
                                    .font(.system(size: 11, weight: active ? .bold : .medium))
                                    .lineLimit(1)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                                    .background(active ? Color.white : Color.white.opacity(0.10))
                                    .foregroundColor(active ? Color(red: 0.08, green: 0.09, blue: 0.11) : Color.white.opacity(0.90))
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    HStack(alignment: .center) {
                        Text("全局转发人工审批")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(.white.opacity(0.92))
                        Spacer()
                        Toggle("", isOn: Binding(
                            get: { st.globalRequireApproval },
                            set: { store.setGlobalApproval($0) }
                        ))
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.small)
                    }
                    .padding(.horizontal, 11)
                    .padding(.vertical, 7)
                    .background(Color.white.opacity(0.075), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }

            // Bottom Actions (perfectly aligned equal-height buttons)
            HStack(spacing: 8) {
                Button {
                    onClose()
                    onOpenWorkbench()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "macwindow")
                            .font(.system(size: 12, weight: .semibold))
                        Text("打开工作台")
                            .font(.system(size: 12, weight: .bold))
                    }
                    .foregroundColor(Color(red: 0.08, green: 0.09, blue: 0.11))
                    .frame(maxWidth: .infinity)
                    .frame(height: 32)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)

                Button {
                    onClose()
                    onOpenInBrowser()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "safari")
                            .font(.system(size: 12, weight: .semibold))
                        Text("浏览器")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundColor(.white)
                    .padding(.horizontal, 14)
                    .frame(height: 32)
                    .background(Color.white.opacity(0.13), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.16), lineWidth: 0.7)
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .frame(width: 372)
        .background(
            ZStack {
                VisualEffectBackground()
                Color(red: 0.07, green: 0.08, blue: 0.10).opacity(0.84)
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Color.white.opacity(0.20), lineWidth: 0.9)
        )
    }
}

// MARK: - App Delegate

final class KeyablePanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

@MainActor
final class HUDAppDelegate: NSObject, NSApplicationDelegate {
    var codexPanel: NSPanel!
    var agyPanel: NSPanel!
    var popoverPanel: KeyablePanel!
    var workbenchWindow: NSWindow?
    var workbenchWebView: WKWebView?
    var statusItem: NSStatusItem!
    var store: BridgeStore!

    private var targetScreen: NSScreen? {
        NSScreen.screens.first(where: { $0.auxiliaryTopLeftArea != nil && $0.auxiliaryTopRightArea != nil })
            ?? NSScreen.main
            ?? NSScreen.screens.first
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let bundleId = Bundle.main.bundleIdentifier {
            let others = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
                .filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
            if let existing = others.first {
                existing.activate(options: [.activateAllWindows])
                NSApp.terminate(nil)
                return
            }
        }

        store = BridgeStore()
        NSApp.setActivationPolicy(.accessory)
        if let iconPath = Bundle.main.path(forResource: "AppIcon", ofType: "icns"),
           let iconImg = NSImage(contentsOfFile: iconPath) {
            NSApp.applicationIconImage = iconImg
        }
        setupMainMenu()

        // Menu bar icon
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.title = "⚡Bridge"
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "展开 / 收起快捷面板", action: #selector(togglePopover), keyEquivalent: "p"))
        menu.addItem(NSMenuItem(title: "显示 / 隐藏刘海胶囊", action: #selector(toggleBadges), keyEquivalent: "h"))
        menu.addItem(NSMenuItem(title: "立即刷新剩余额度", action: #selector(triggerQuotaRefresh), keyEquivalent: "u"))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "打开工作台窗口", action: #selector(openWorkbench), keyEquivalent: "w"))
        menu.addItem(NSMenuItem(title: "强制刷新工作台", action: #selector(reloadWorkbench), keyEquivalent: "r"))
        menu.addItem(NSMenuItem(title: "在浏览器打开 (\(store.baseURL.absoluteString))", action: #selector(openInBrowser), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "复制本地地址", action: #selector(copyLocalURL), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "退出 Agent Bridge", action: #selector(quit), keyEquivalent: "q"))
        statusItem.menu = menu

        // Dual Notch Capsule Panels (Left = Codex, Right = Antigravity)
        codexPanel = makeBadgePanel(isAgy: false)
        agyPanel = makeBadgePanel(isAgy: true)

        // Dropdown Popover Panel anchored below the Notch
        popoverPanel = KeyablePanel(
            contentRect: NSRect(x: 0, y: 0, width: 372, height: 260),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        popoverPanel.level = .statusBar + 2
        popoverPanel.appearance = NSAppearance(named: .darkAqua)
        popoverPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        popoverPanel.isOpaque = false
        popoverPanel.backgroundColor = .clear
        popoverPanel.hasShadow = true
        popoverPanel.hidesOnDeactivate = false
        popoverPanel.contentView = FirstMouseHostingView(
            rootView: NotchPopoverView(
                store: store,
                onOpenWorkbench: { [weak self] in self?.openWorkbench() },
                onOpenInBrowser: { [weak self] in self?.openInBrowser() },
                onClose: { [weak self] in self?.hidePopover() }
            )
        )

        // Dismiss popover on outside click or Esc
        NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.popoverPanel.isVisible else { return }
                let mouse = NSEvent.mouseLocation
                if !self.popoverPanel.frame.contains(mouse)
                    && !self.codexPanel.frame.contains(mouse)
                    && !self.agyPanel.frame.contains(mouse) {
                    self.hidePopover()
                }
            }
        }
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            if event.keyCode == 53, self.popoverPanel.isVisible {
                self.hidePopover()
                return nil
            }
            let mods = event.modifierFlags.intersection([.command, .option, .control, .shift])
            if mods == .command,
               event.charactersIgnoringModifiers?.lowercased() == "r",
               self.workbenchWindow?.isKeyWindow == true {
                self.reloadWorkbench()
                return nil
            }
            return event
        }

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(repositionBadges),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(repositionBadges),
            name: NSWorkspace.didWakeNotification,
            object: nil
        )
        NSWorkspace.shared.notificationCenter.addObserver(
            self,
            selector: #selector(repositionBadges),
            name: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil
        )

        repositionBadges()
        codexPanel.orderFrontRegardless()
        agyPanel.orderFrontRegardless()
    }

    private func makeBadgePanel(isAgy: Bool) -> NSPanel {
        let p = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 82, height: 22),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        p.animationBehavior = .none
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = .statusBar + 1
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        p.hidesOnDeactivate = false
        p.contentView = FirstMouseHostingView(
            rootView: NotchCapsuleView(
                isAgy: isAgy,
                store: store,
                onTogglePopover: { [weak self] in self?.togglePopover() },
                onLayoutChange: { [weak self] in self?.repositionBadges() }
            )
        )
        return p
    }

    @objc func repositionBadges() {
        guard let screen = targetScreen else { return }
        let leftW = store.badgeWidth(isAgy: false)
        let rightW = store.badgeWidth(isAgy: true)

        if let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            // Native MacBook Notch: flank left & right edges seamlessly inside the menu bar
            codexPanel.setFrame(
                NSRect(x: left.maxX - 6 - leftW, y: floor(left.midY - 11), width: leftW, height: 22),
                display: true
            )
            agyPanel.setFrame(
                NSRect(x: right.minX + 6, y: floor(right.midY - 11), width: rightW, height: 22),
                display: true
            )
        } else {
            // Non-notch external display fallback: sit side-by-side at top center
            let f = screen.visibleFrame
            let gap: CGFloat = 6
            let totalW = leftW + gap + rightW
            let startX = floor(f.midX - totalW / 2)
            let topY = f.maxY - 28
            codexPanel.setFrame(NSRect(x: startX, y: topY, width: leftW, height: 22), display: true)
            agyPanel.setFrame(NSRect(x: startX + leftW + gap, y: topY, width: rightW, height: 22), display: true)
        }

        if store.showBadges {
            codexPanel.orderFrontRegardless()
            agyPanel.orderFrontRegardless()
        }
    }

    @objc func togglePopover() {
        if popoverPanel.isVisible {
            hidePopover()
        } else {
            showPopover()
        }
    }

    private func showPopover() {
        guard let screen = targetScreen else { return }
        popoverPanel.contentView?.layoutSubtreeIfNeeded()
        let fitting = popoverPanel.contentView?.fittingSize ?? NSSize(width: 372, height: 270)
        let width: CGFloat = 372
        let height = max(230, min(480, ceil(fitting.height)))
        let centerX: CGFloat
        let topY: CGFloat
        if let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            centerX = (left.maxX + right.minX) / 2
            topY = min(left.minY, right.minY) - 6
        } else {
            centerX = screen.visibleFrame.midX
            topY = screen.visibleFrame.maxY - 34
        }
        popoverPanel.setFrame(
            NSRect(x: floor(centerX - width / 2), y: floor(topY - height), width: width, height: height),
            display: true
        )
        popoverPanel.orderFrontRegardless()
        store.popoverOpen = true
    }

    private func hidePopover() {
        popoverPanel.orderOut(nil)
        store.popoverOpen = false
    }

    @objc func toggleBadges() {
        store.showBadges.toggle()
        if store.showBadges {
            repositionBadges()
            codexPanel.orderFrontRegardless()
            agyPanel.orderFrontRegardless()
        } else {
            codexPanel.orderOut(nil)
            agyPanel.orderOut(nil)
            hidePopover()
        }
    }

    @objc func triggerQuotaRefresh() {
        store.refreshQuota()
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(NSMenuItem(title: "退出 Agent Bridge", action: #selector(quit), keyEquivalent: "q"))
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"))
        editMenu.addItem(NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z"))
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editMenu.addItem(NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        let reloadItem = NSMenuItem(title: "Reload Workbench", action: #selector(reloadWorkbench), keyEquivalent: "r")
        reloadItem.target = self
        viewMenu.addItem(reloadItem)
        let browserItem = NSMenuItem(title: "在浏览器打开 (\(store.baseURL.absoluteString))", action: #selector(openInBrowser), keyEquivalent: "o")
        browserItem.target = self
        viewMenu.addItem(browserItem)
        let copyURLItem = NSMenuItem(title: "复制本地地址", action: #selector(copyLocalURL), keyEquivalent: "C")
        copyURLItem.target = self
        viewMenu.addItem(copyURLItem)
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(NSMenuItem(title: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
        viewItem.submenu = viewMenu
        mainMenu.addItem(viewItem)

        NSApp.mainMenu = mainMenu
    }

    @objc func reloadWorkbench() {
        workbenchWebView?.reloadFromOrigin()
    }

    @objc func openWorkbench() {
        if let win = workbenchWindow {
            win.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1220, height: 780),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "Agent Bridge Workbench · \(store.baseURL.absoluteString)"
        win.center()
        win.isReleasedWhenClosed = false
        let webView = WKWebView(frame: win.contentView?.bounds ?? .zero)
        webView.autoresizingMask = [.width, .height]
        webView.load(URLRequest(url: store.baseURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData))
        win.contentView = webView
        workbenchWebView = webView
        workbenchWindow = win
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func openInBrowser() {
        NSWorkspace.shared.open(store.baseURL)
    }

    @objc func copyLocalURL() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(store.baseURL.absoluteString, forType: .string)
    }

    @objc func quit() {
        NSApp.terminate(nil)
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = HUDAppDelegate()
    app.delegate = delegate
    app.run()
}
