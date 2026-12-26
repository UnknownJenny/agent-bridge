import AppKit
import AVFoundation
import Carbon
import QuartzCore
import Speech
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
    let hudDisplayMode: String?
    let modes: [BridgeMode]
    let peers: [BridgePeer]
    let rooms: [BridgeRoom]?
    let quota: QuotaSnapshot?
    let pendingApprovals: [BridgeMessage]
    let recentMessages: [BridgeMessage]
}

// MARK: - Display Mode

enum HUDDisplayMode: String, CaseIterable, Identifiable {
    case notch = "notch"
    case floating = "floating"
    case menubar = "menubar"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .notch: return "刘海双胶囊"
        case .floating: return "悬浮球"
        case .menubar: return "仅菜单栏"
        }
    }
}

// MARK: - Store

@MainActor
final class BridgeStore: ObservableObject {
    @Published var state: BridgeState?
    @Published var connected: Bool = false
    @Published var popoverOpen: Bool = false
    @Published var refreshingQuota: Bool = false
    @Published var displayMode: HUDDisplayMode {
        didSet {
            UserDefaults.standard.set(displayMode.rawValue, forKey: "agentBridge.hudDisplayMode")
            onDisplayStateChanged?()
        }
    }

    var onDisplayStateChanged: (() -> Void)?
    private var lastSyncedServerMode: String?

    let baseURL = URL(string: ProcessInfo.processInfo.environment["AGENT_BRIDGE_URL"] ?? "http://127.0.0.1:4789")!
    private var timer: Timer?

    init() {
        let saved = UserDefaults.standard.string(forKey: "agentBridge.hudDisplayMode") ?? ""
        if saved == "topRight" {
            self.displayMode = .floating
        } else {
            self.displayMode = HUDDisplayMode(rawValue: saved) ?? .notch
        }
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
    }

    var menuBarTitle: String {
        if displayMode != .menubar {
            if pendingApprovalCount > 0 { return "⚡\(pendingApprovalCount)" }
            return "⚡"
        }
        if !connected { return "⚡×" }
        if pendingApprovalCount > 0 { return "⚡⚠\(pendingApprovalCount)" }
        let cRun = codexRunningCount
        let aRun = agyRunningCount
        let cPart: String = {
            if cRun > 0 { return "▶\(cRun)" }
            if let q = state?.quota?.codex, q.available, let p = q.percent { return "\(p)" }
            return "—"
        }()
        let aPart: String = {
            if aRun > 0 { return "▶\(aRun)" }
            if let q = state?.quota?.antigravity, q.available, let p = q.percent { return "\(p)" }
            return "—"
        }()
        return "⚡\(cPart)·\(aPart)"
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
                    if let srvRaw = decoded.hudDisplayMode,
                       srvRaw != self.lastSyncedServerMode,
                       let srvMode = HUDDisplayMode(rawValue: srvRaw) {
                        self.lastSyncedServerMode = srvRaw
                        if self.displayMode != srvMode {
                            self.displayMode = srvMode
                        }
                    }
                    self.onDisplayStateChanged?()
                }
            } else {
                Task { @MainActor in
                    self.connected = false
                    self.onDisplayStateChanged?()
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

    func setDisplayMode(_ mode: HUDDisplayMode) {
        lastSyncedServerMode = mode.rawValue
        displayMode = mode
        post(path: "api/mode", body: ["hudDisplayMode": mode.rawValue])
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
        guard let q = quota, q.available, let f = q.fraction else { return Color.white.opacity(0.32) }
        let pct = (f * 100).rounded()
        if pct < 10 { return Color(red: 1.0, green: 0.30, blue: 0.26) }
        if pct < 30 { return Color(red: 1.0, green: 0.65, blue: 0.08) }
        return isAgy ? Color(red: 0.26, green: 0.64, blue: 1.0) : Color.white.opacity(0.95)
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

/// True native Apple Control Center Liquid Glass circle:
/// - macOS 26+: real `NSGlassEffectView` (`style = .clear`, `.darkAqua`, ultra-clear smoked tint)
///   for true edge refraction + high-contrast pure white foreground over both light & dark wallpapers.
/// - Older macOS fallback: masked `.hudWindow` / `.fullScreenUI` dark translucent blur.
struct AdaptiveGlassCircle: NSViewRepresentable {
    let diameter: CGFloat
    var tintColor: NSColor? = nil

    func makeNSView(context: Context) -> NSView {
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.appearance = NSAppearance(named: .darkAqua)
            glass.style = .clear
            glass.cornerRadius = diameter / 2
            glass.tintColor = tintColor
            return glass
        } else {
            let view = NSVisualEffectView()
            view.appearance = NSAppearance(named: .darkAqua)
            view.material = .fullScreenUI
            view.blendingMode = .behindWindow
            view.state = .active
            view.maskImage = Self.circleMask(diameter: diameter)
            return view
        }
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        if #available(macOS 26.0, *), let glass = nsView as? NSGlassEffectView {
            glass.appearance = NSAppearance(named: .darkAqua)
            glass.style = .clear
            glass.cornerRadius = diameter / 2
            glass.tintColor = tintColor
        } else if let vfx = nsView as? NSVisualEffectView {
            vfx.maskImage = Self.circleMask(diameter: diameter)
        }
    }

    private static func circleMask(diameter: CGFloat) -> NSImage {
        let size = NSSize(width: diameter, height: diameter)
        let img = NSImage(size: size, flipped: false) { rect in
            NSColor.black.setFill()
            NSBezierPath(ovalIn: rect).fill()
            return true
        }
        img.capInsets = NSEdgeInsets()
        img.resizingMode = .stretch
        return img
    }
}

/// Apple Control Center style Ultra-Clear Liquid Glass floating orb (54×54 inside 70×70 canvas):
/// - Matches macOS 26 Control Center: ultra-clear smoked Liquid Glass + razor-sharp pure white glyphs.
/// - Entire orb is directly draggable (no drag handle); single-click opens quick popover.
/// - Precision 2.6pt split-arc ring (Left = Codex pure white, Right = Antigravity Control Center blue).
/// - Hover cross-fades cleanly to show both exact values (`C` / `A`).
struct FloatingOrbView: View {
    @ObservedObject var store: BridgeStore
    @State private var isHovering: Bool = false

    private let orbSize: CGFloat = 54

    private var codexQuota: AgentQuota? { store.state?.quota?.codex }
    private var agyQuota: AgentQuota? { store.state?.quota?.antigravity }

    private var codexFrac: Double {
        guard let q = codexQuota, q.available, let f = q.fraction else { return 0 }
        return max(0.03, min(1, f))
    }

    private var agyFrac: Double {
        guard let q = agyQuota, q.available, let f = q.fraction else { return 0 }
        return max(0.03, min(1, f))
    }

    private var codexArcColor: Color {
        guard let q = codexQuota, q.available, let f = q.fraction else { return Color.white.opacity(0.30) }
        let pct = (f * 100).rounded()
        if pct < 10 { return Color(red: 1.0, green: 0.30, blue: 0.26) }
        if pct < 30 { return Color(red: 1.0, green: 0.65, blue: 0.08) }
        return Color.white.opacity(0.96)
    }

    private var agyArcColor: Color {
        guard let q = agyQuota, q.available, let f = q.fraction else { return Color.white.opacity(0.24) }
        let pct = (f * 100).rounded()
        if pct < 10 { return Color(red: 1.0, green: 0.30, blue: 0.26) }
        if pct < 30 { return Color(red: 1.0, green: 0.65, blue: 0.08) }
        // Apple Control Center iconic vivid blue (Wi-Fi / Bluetooth accent)
        return Color(red: 0.26, green: 0.64, blue: 1.0)
    }

    private var totalRunning: Int {
        let peerRun = (store.state?.peers ?? []).filter { $0.state == "running" }.count
        let roomRun = (store.state?.rooms ?? []).filter { $0.status == "running" }.count
        return peerRun + roomRun
    }

    private var hasAlert: Bool { store.pendingApprovalCount > 0 }

    private var heroPercent: Int? {
        let c = (codexQuota?.available == true) ? codexQuota?.percent : nil
        let a = (agyQuota?.available == true) ? agyQuota?.percent : nil
        switch (c, a) {
        case let (cv?, av?): return min(cv, av)
        case let (cv?, nil): return cv
        case let (nil, av?): return av
        case (nil, nil): return nil
        }
    }

    private var heroNumberColor: Color {
        guard let p = heroPercent else { return Color.white.opacity(0.75) }
        if p < 10 { return Color(red: 1.0, green: 0.38, blue: 0.34) }
        if p < 30 { return Color(red: 1.0, green: 0.72, blue: 0.20) }
        return .white
    }

    private var tooltipText: String {
        if !store.connected { return "Agent Bridge · 服务离线（拖动移动 · 单击展开）" }
        var lines: [String] = []
        if hasAlert { lines.append("待审批 \(store.pendingApprovalCount) 条") }
        if totalRunning > 0 { lines.append("运行中 \(totalRunning) 个任务") }
        let cStr = (codexQuota?.available == true && codexQuota?.percent != nil) ? "\(codexQuota!.percent!)%" : "—"
        let aStr = (agyQuota?.available == true && agyQuota?.percent != nil) ? "\(agyQuota!.percent!)%" : "—"
        lines.append("左弧 Codex \(cStr) · 右弧 Agy \(aStr)")
        lines.append("整球可拖动 · 单击展开快捷面板（⌥⇧B）")
        return lines.joined(separator: "\n")
    }

    var body: some View {
        let isRunning = store.connected && !hasAlert && totalRunning > 0
        // Ultra-clear Control Center smoked glass tint: super transparent yet keeps white typography razor-sharp
        let glassTint: NSColor = hasAlert
            ? NSColor.systemOrange.withAlphaComponent(0.32)
            : NSColor(white: 0.03, alpha: isHovering ? 0.62 : 0.56)

        ZStack {
            // 0. True circular soft ambient shadow (never apply SwiftUI .shadow to NSViewRepresentable!)
            Circle()
                .fill(Color.black.opacity(isHovering ? 0.22 : 0.14))
                .frame(width: orbSize - 2, height: orbSize - 2)
                .blur(radius: isHovering ? 6.5 : 4.5)
                .offset(y: isHovering ? 2.5 : 1.5)

            // 1. Ultra-Clear Control Center Liquid Glass Sphere
            ZStack {
                AdaptiveGlassCircle(diameter: orbSize, tintColor: glassTint)
                    .frame(width: orbSize, height: orbSize)

                // Crisp Apple Control Center specular glass rim (top-left & bottom-right catch-light)
                Circle()
                    .strokeBorder(
                        LinearGradient(
                            colors: [
                                Color.white.opacity(isHovering ? 0.72 : 0.56),
                                Color.white.opacity(0.08),
                                Color.white.opacity(isHovering ? 0.48 : 0.36)
                            ],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 0.85
                    )
                    .frame(width: orbSize, height: orbSize)
            }

            // 2. High-Contrast Dual-Arc Progress Ring (Left = Codex White, Right = Antigravity Control Blue)
            ZStack {
                // Left track
                Circle()
                    .trim(from: 0, to: 0.43)
                    .stroke(Color.white.opacity(0.24), style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
                    .rotationEffect(.degrees(102.6))

                // Left fill (Codex, bottom -> top)
                Circle()
                    .trim(from: 0, to: 0.43 * codexFrac)
                    .stroke(codexArcColor, style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
                    .rotationEffect(.degrees(102.6))
                    .animation(.easeOut(duration: 0.28), value: codexFrac)

                // Right track (mirrored)
                Circle()
                    .trim(from: 0, to: 0.43)
                    .stroke(Color.white.opacity(0.24), style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
                    .rotationEffect(.degrees(102.6))
                    .scaleEffect(x: -1, y: 1)

                // Right fill (Antigravity, mirrored bottom -> top)
                Circle()
                    .trim(from: 0, to: 0.43 * agyFrac)
                    .stroke(agyArcColor, style: StrokeStyle(lineWidth: 2.6, lineCap: .round))
                    .rotationEffect(.degrees(102.6))
                    .scaleEffect(x: -1, y: 1)
                    .animation(.easeOut(duration: 0.28), value: agyFrac)

                // Pure white luminous shimmer orbit when running (0 fps when idle)
                if isRunning {
                    TimelineView(.animation(minimumInterval: 1.0 / 24.0, paused: false)) { tick in
                        let deg = (tick.date.timeIntervalSinceReferenceDate * 155).truncatingRemainder(dividingBy: 360)
                        Circle()
                            .trim(from: 0, to: 0.26)
                            .stroke(
                                AngularGradient(
                                    colors: [
                                        Color.white.opacity(0.0),
                                        Color.white.opacity(0.95)
                                    ],
                                    center: .center
                                ),
                                style: StrokeStyle(lineWidth: 2.8, lineCap: .round)
                            )
                            .rotationEffect(.degrees(deg))
                    }
                }
            }
            .frame(width: 42, height: 42)
            .shadow(color: Color.black.opacity(0.25), radius: 1.2, x: 0, y: 0.5)

            // 3. Razor-Sharp Pure White SF Pro Rounded Typography (Apple Control Center contrast)
            Group {
                if !store.connected {
                    Text("—")
                        .font(.system(size: 15, weight: .bold, design: .rounded))
                        .foregroundColor(.white.opacity(0.72))
                } else if hasAlert {
                    VStack(spacing: -1) {
                        Text("\(store.pendingApprovalCount)")
                            .font(.system(size: 16, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundColor(.white)
                        Text("待批")
                            .font(.system(size: 8.5, weight: .bold, design: .rounded))
                            .foregroundColor(.white.opacity(0.92))
                    }
                } else if isRunning {
                    VStack(spacing: 0.5) {
                        Text("\(totalRunning)")
                            .font(.system(size: 15.5, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundColor(.white)
                        Text("运行")
                            .font(.system(size: 8, weight: .semibold, design: .rounded))
                            .foregroundColor(.white.opacity(0.85))
                    }
                } else if isHovering {
                    VStack(spacing: 1.5) {
                        HStack(spacing: 2.5) {
                            Text("C")
                                .font(.system(size: 8.5, weight: .bold, design: .rounded))
                                .foregroundColor(.white.opacity(0.72))
                            Text(codexQuota?.available == true && codexQuota?.percent != nil ? "\(codexQuota!.percent!)" : "—")
                                .font(.system(size: 11, weight: .bold, design: .rounded))
                                .monospacedDigit()
                                .foregroundColor(.white)
                        }
                        HStack(spacing: 2.5) {
                            Text("A")
                                .font(.system(size: 8.5, weight: .bold, design: .rounded))
                                .foregroundColor(agyArcColor)
                            Text(agyQuota?.available == true && agyQuota?.percent != nil ? "\(agyQuota!.percent!)" : "—")
                                .font(.system(size: 11, weight: .bold, design: .rounded))
                                .monospacedDigit()
                                .foregroundColor(.white)
                        }
                    }
                } else {
                    if let p = heroPercent {
                        Text("\(p)")
                            .font(.system(size: 17, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundColor(heroNumberColor)
                            .lineLimit(1)
                    } else {
                        Text("—")
                            .font(.system(size: 15, weight: .bold, design: .rounded))
                            .foregroundColor(.white.opacity(0.75))
                    }
                }
            }
            .shadow(color: Color.black.opacity(0.40), radius: 2.0, x: 0, y: 0.8)
            .animation(.easeInOut(duration: 0.14), value: isHovering)
        }
        .frame(width: 70, height: 70)
        .scaleEffect(isHovering ? 1.05 : 1.0)
        .animation(.spring(response: 0.24, dampingFraction: 0.74), value: isHovering)
        .contentShape(Circle().inset(by: 7))
        .onHover { hovering in
            isHovering = hovering
        }
        .help(tooltipText)
    }
}

final class DraggablePillHostingView<Content: View>: NSHostingView<Content> {
    var onClick: (() -> Void)?
    var onDragStarted: (() -> Void)?
    var onDragFinished: ((NSPoint) -> Void)?

    private var dragStartScreen: NSPoint = .zero
    private var windowStartOrigin: NSPoint = .zero
    private var didDrag: Bool = false

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        dragStartScreen = NSEvent.mouseLocation
        windowStartOrigin = window?.frame.origin ?? .zero
        didDrag = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let win = window else { return }
        let cur = NSEvent.mouseLocation
        let dx = cur.x - dragStartScreen.x
        let dy = cur.y - dragStartScreen.y
        if !didDrag && hypot(dx, dy) > 4 {
            didDrag = true
            onDragStarted?()
        }
        if didDrag {
            win.setFrameOrigin(NSPoint(x: round(windowStartOrigin.x + dx), y: round(windowStartOrigin.y + dy)))
        }
    }

    override func mouseUp(with event: NSEvent) {
        if didDrag {
            if let origin = window?.frame.origin {
                onDragFinished?(origin)
            }
        } else {
            onClick?()
        }
        didDrag = false
    }
}

// MARK: - Dropdown Quick Panel (below Notch)

/// Unified Apple Control Center Liquid Glass panel background (matches FloatingOrbView 1:1).
struct ControlCenterGlassBackground: NSViewRepresentable {
    var cornerRadius: CGFloat = 18

    func makeNSView(context: Context) -> NSView {
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.appearance = NSAppearance(named: .darkAqua)
            glass.style = .clear
            glass.cornerRadius = cornerRadius
            glass.tintColor = NSColor(white: 0.03, alpha: 0.60)
            return glass
        } else {
            let view = NSVisualEffectView()
            view.material = .hudWindow
            view.blendingMode = .behindWindow
            view.state = .active
            view.appearance = NSAppearance(named: .darkAqua)
            view.wantsLayer = true
            view.layer?.cornerRadius = cornerRadius
            view.layer?.masksToBounds = true
            return view
        }
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        if #available(macOS 26.0, *), let glass = nsView as? NSGlassEffectView {
            glass.appearance = NSAppearance(named: .darkAqua)
            glass.style = .clear
            glass.cornerRadius = cornerRadius
            glass.tintColor = NSColor(white: 0.03, alpha: 0.60)
        }
    }
}

struct QuotaMiniCard: View {
    let title: String
    let icon: NSImage
    let quota: AgentQuota?
    let activeCount: Int
    var accentColor: Color = .white

    var body: some View {
        let color: Color = {
            guard let q = quota, q.available, let f = q.fraction else { return Color.white.opacity(0.32) }
            let pct = (f * 100).rounded()
            if pct < 10 { return Color(red: 1.0, green: 0.30, blue: 0.26) }
            if pct < 30 { return Color(red: 1.0, green: 0.65, blue: 0.08) }
            return accentColor
        }()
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
                        .foregroundColor(Color.white.opacity(0.84))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.white.opacity(0.16), lineWidth: 0.75)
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
                        .fill(store.connected ? Color(red: 0.19, green: 0.82, blue: 0.35) : Color(red: 1.0, green: 0.30, blue: 0.26))
                        .frame(width: 6.5, height: 6.5)
                    Text(store.connected ? "已连接" : "离线")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(.white.opacity(0.95))
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(Color.black.opacity(0.22), in: Capsule())

                Spacer()

                Button {
                    store.refreshQuota()
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(.white.opacity(store.refreshingQuota ? 0.42 : 0.95))
                        .frame(width: 24, height: 24)
                        .background(Color.black.opacity(0.20), in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(store.refreshingQuota)
                .help("刷新 Codex 与 Agy 剩余额度（0 token）")

                Button { onClose() } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundColor(.white.opacity(0.95))
                        .frame(width: 24, height: 24)
                        .background(Color.black.opacity(0.20), in: Circle())
                }
                .buttonStyle(.plain)
            }

            // Dual Quota Cards
            HStack(spacing: 10) {
                QuotaMiniCard(
                    title: "Codex",
                    icon: CapsuleIcons.codex,
                    quota: store.state?.quota?.codex,
                    activeCount: store.codexRunningCount,
                    accentColor: .white
                )
                QuotaMiniCard(
                    title: "Antigravity",
                    icon: CapsuleIcons.antigravity,
                    quota: store.state?.quota?.antigravity,
                    activeCount: store.agyRunningCount,
                    accentColor: Color(red: 0.26, green: 0.64, blue: 1.0)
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

            // Global Approval Row
            if let st = store.state {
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
                .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(Color.white.opacity(0.15), lineWidth: 0.7)
                )
            }

            // Display Mode Switcher (avoids Notch conflicts with NotchDesk / BoringNotch etc.)
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("悬浮显示位置")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundColor(.white.opacity(0.84))
                    Spacer()
                    Text("随时唤起 ⌥⇧B")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(.white.opacity(0.76))
                }
                HStack(spacing: 5) {
                    ForEach(HUDDisplayMode.allCases) { mode in
                        let active = store.displayMode == mode
                        Button {
                            store.setDisplayMode(mode)
                        } label: {
                            Text(mode.label)
                                .font(.system(size: 11, weight: active ? .bold : .semibold))
                                .lineLimit(1)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 5.5)
                                .background(active ? Color.white : Color.white.opacity(0.10))
                                .foregroundColor(active ? Color(red: 0.08, green: 0.09, blue: 0.11) : Color.white.opacity(0.94))
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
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
                    .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(Color.white.opacity(0.20), lineWidth: 0.75)
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .frame(width: 372)
        .background(ControlCenterGlassBackground(cornerRadius: 18))
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [
                            Color.white.opacity(0.50),
                            Color.white.opacity(0.10),
                            Color.white.opacity(0.32)
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 0.85
                )
        )
    }
}

// MARK: - Native macOS Speech-to-Text Bridge (for WKWebView)

@MainActor
final class NativeSpeechController: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    private let audioEngine = AVAudioEngine()
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var speechRecognizer: SFSpeechRecognizer?
    private var isListening = false

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "nativeSpeech",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        if action == "start" {
            let lang = (body["lang"] as? String) ?? "zh-CN"
            startListening(lang: lang)
        } else if action == "stop" {
            stopListening(emitDone: true)
        }
    }

    private func emit(listening: Bool, text: String? = nil, isFinal: Bool = false, error: String? = nil) {
        var payload: [String: Any] = [
            "listening": listening,
            "isFinal": isFinal,
        ]
        if let text { payload["text"] = text }
        if let error { payload["error"] = error }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.dispatchEvent(new CustomEvent('agent-bridge:speech', { detail: \(json) }));"
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    func startListening(lang: String) {
        if isListening {
            stopListening(emitDone: true)
            return
        }
        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            Task { @MainActor in
                guard let self else { return }
                switch authStatus {
                case .authorized:
                    self.requestMicAndBegin(lang: lang)
                case .denied:
                    self.emit(listening: false, error: "请在「系统设置 → 隐私与安全性 → 语音识别」中允许 Agent Bridge")
                case .restricted:
                    self.emit(listening: false, error: "当前系统限制了语音识别功能")
                case .notDetermined:
                    self.emit(listening: false, error: "未获得语音识别授权，请重试")
                @unknown default:
                    self.emit(listening: false, error: "语音识别不可用")
                }
            }
        }
    }

    private func requestMicAndBegin(lang: String) {
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
            Task { @MainActor in
                guard let self else { return }
                guard granted else {
                    self.emit(listening: false, error: "请在「系统设置 → 隐私与安全性 → 麦克风」中允许 Agent Bridge")
                    return
                }
                self.beginSession(lang: lang)
            }
        }
    }

    private func beginSession(lang: String) {
        stopListening(emitDone: false)
        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)) ?? SFSpeechRecognizer()
        guard let recognizer, recognizer.isAvailable else {
            emit(listening: false, error: "macOS 语音识别服务暂不可用")
            return
        }
        self.speechRecognizer = recognizer

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        if recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = false
        }
        self.recognitionRequest = request

        let inputNode = audioEngine.inputNode
        let recordingFormat = inputNode.outputFormat(forBus: 0)
        guard recordingFormat.sampleRate > 0 && recordingFormat.channelCount > 0 else {
            emit(listening: false, error: "未检测到可用的麦克风输入设备")
            return
        }
        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { [weak request] buffer, _ in
            request?.append(buffer)
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            emit(listening: false, error: "无法启动麦克风：\(error.localizedDescription)")
            return
        }

        isListening = true
        emit(listening: true, text: "", isFinal: false)

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                guard let self else { return }
                if let result {
                    let transcript = result.bestTranscription.formattedString
                    self.emit(listening: !result.isFinal && self.isListening, text: transcript, isFinal: result.isFinal)
                    if result.isFinal {
                        self.stopListening(emitDone: false)
                    }
                }
                if let error {
                    // Ignore benign cancellation errors when user clicks stop
                    if self.isListening {
                        let nsErr = error as NSError
                        if nsErr.code != 216 && nsErr.code != 301 {
                            self.emit(listening: false, error: "语音识别中断：\(error.localizedDescription)")
                        }
                        self.stopListening(emitDone: true)
                    }
                }
            }
        }
    }

    func stopListening(emitDone: Bool) {
        let wasListening = isListening
        isListening = false
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        audioEngine.inputNode.removeTap(onBus: 0)
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil
        if emitDone && wasListening {
            emit(listening: false, isFinal: true)
        }
    }
}

// MARK: - App Delegate

final class KeyablePanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

private weak var globalHUDDelegate: HUDAppDelegate?

@MainActor
final class HUDAppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate {
    var codexPanel: NSPanel!
    var agyPanel: NSPanel!
    var floatingPanel: NSPanel!
    var popoverPanel: KeyablePanel!
    var workbenchWindow: NSWindow?
    var workbenchWebView: WKWebView?
    let speechController = NativeSpeechController()
    var statusItem: NSStatusItem!
    var store: BridgeStore!
    private var hotKeyRef: EventHotKeyRef?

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
        NSApp.setActivationPolicy(.regular)
        if let iconPath = Bundle.main.path(forResource: "AppIcon", ofType: "icns"),
           let iconImg = NSImage(contentsOfFile: iconPath) {
            NSApp.applicationIconImage = iconImg
        }
        setupMainMenu()

        // Menu bar icon (ultra-compact so it won't be pushed behind the Notch; global hotkey ⌥⇧B always works)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.font = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
        statusItem.button?.title = store.menuBarTitle
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "展开 / 收起快捷面板 (⌥⇧B)", action: #selector(togglePopover), keyEquivalent: "p"))
        let modeMenuItem = NSMenuItem(title: "显示模式", action: nil, keyEquivalent: "")
        let modeSub = NSMenu()
        for mode in HUDDisplayMode.allCases {
            let mi = NSMenuItem(title: mode.label, action: #selector(selectDisplayMode(_:)), keyEquivalent: "")
            mi.representedObject = mode.rawValue
            mi.state = store.displayMode == mode ? .on : .off
            modeSub.addItem(mi)
        }
        modeMenuItem.submenu = modeSub
        menu.addItem(modeMenuItem)
        menu.addItem(NSMenuItem(title: "立即刷新剩余额度", action: #selector(triggerQuotaRefresh), keyEquivalent: "u"))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "打开工作台窗口", action: #selector(openWorkbench), keyEquivalent: "w"))
        menu.addItem(NSMenuItem(title: "强制刷新工作台", action: #selector(reloadWorkbench), keyEquivalent: "r"))
        menu.addItem(NSMenuItem(title: "在浏览器打开 (\(store.baseURL.absoluteString))", action: #selector(openInBrowser), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "复制本地地址", action: #selector(copyLocalURL), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "退出 Agent Bridge", action: #selector(quit), keyEquivalent: "q"))
        statusItem.menu = menu

        store.onDisplayStateChanged = { [weak self] in
            self?.syncDisplayChrome()
        }

        // Dual Notch Capsule Panels (Left = Codex, Right = Antigravity)
        codexPanel = makeBadgePanel(isAgy: false)
        agyPanel = makeBadgePanel(isAgy: true)

        // Freely Draggable Unified Floating Pill Panel (for `.floating` mode)
        floatingPanel = makeFloatingPanel()
        registerGlobalHotKey()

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

        // Dismiss popover on ANY outside click (both other apps AND inside our own Workbench window), focus loss, or Esc
        NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                self?.dismissPopoverIfOutside(NSEvent.mouseLocation)
            }
        }
        NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            if let self, self.popoverPanel.isVisible {
                self.dismissPopoverIfOutside(NSEvent.mouseLocation)
            }
            return event
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handlePopoverResignKey),
            name: NSWindow.didResignKeyNotification,
            object: popoverPanel
        )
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
        syncDisplayChrome()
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

    private func makeFloatingPanel() -> NSPanel {
        let p = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 70, height: 70),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        p.appearance = NSAppearance(named: .darkAqua)
        p.animationBehavior = .none
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = .floating
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.hidesOnDeactivate = false
        let host = DraggablePillHostingView(
            rootView: FloatingOrbView(store: store)
        )
        host.onClick = { [weak self] in self?.togglePopover() }
        host.onDragStarted = { [weak self] in
            if self?.popoverPanel.isVisible == true {
                self?.hidePopover()
            }
        }
        host.onDragFinished = { [weak self] origin in
            UserDefaults.standard.set(Double(origin.x), forKey: "agentBridge.floatingX")
            UserDefaults.standard.set(Double(origin.y), forKey: "agentBridge.floatingY")
        }
        p.contentView = host
        return p
    }

    private func registerGlobalHotKey() {
        globalHUDDelegate = self
        var eventSpec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, _ -> OSStatus in
                Task { @MainActor in
                    globalHUDDelegate?.togglePopover()
                }
                return noErr
            },
            1,
            &eventSpec,
            nil,
            nil
        )
        let hotKeyID = EventHotKeyID(signature: 0x41424844, id: 1) // 'ABHD'
        // Option + Shift + B (keyCode 11 = 'b') — works globally without Accessibility permission
        RegisterEventHotKey(
            11,
            UInt32(optionKey | shiftKey),
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    @objc func repositionBadges() {
        guard let screen = targetScreen else { return }
        if store.displayMode == .menubar {
            codexPanel.orderOut(nil)
            agyPanel.orderOut(nil)
            floatingPanel.orderOut(nil)
            return
        }

        let leftW = store.badgeWidth(isAgy: false)
        let rightW = store.badgeWidth(isAgy: true)

        if store.displayMode == .floating {
            codexPanel.orderOut(nil)
            agyPanel.orderOut(nil)
            let orbSize: CGFloat = 70
            let savedX = UserDefaults.standard.object(forKey: "agentBridge.floatingX") as? Double
            let savedY = UserDefaults.standard.object(forKey: "agentBridge.floatingY") as? Double
            var origin: NSPoint
            if let sx = savedX, let sy = savedY {
                origin = NSPoint(x: sx, y: sy)
                // Keep visible on at least one connected screen
                let onAnyScreen = NSScreen.screens.contains { s in
                    s.visibleFrame.intersects(NSRect(x: origin.x, y: origin.y, width: orbSize, height: orbSize))
                }
                if !onAnyScreen {
                    let f = screen.visibleFrame
                    origin = NSPoint(x: f.maxX - orbSize - 18, y: f.maxY - orbSize - 18)
                }
            } else {
                let f = screen.visibleFrame
                origin = NSPoint(x: f.maxX - orbSize - 18, y: f.maxY - orbSize - 18)
            }
            floatingPanel.setFrame(NSRect(x: origin.x, y: origin.y, width: orbSize, height: orbSize), display: true)
            floatingPanel.orderFrontRegardless()
            if popoverPanel.isVisible {
                positionPopover(animate: true)
            }
            return
        }

        floatingPanel.orderOut(nil)
        let gap: CGFloat = 6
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
            let totalW = leftW + gap + rightW
            let startX = floor(f.midX - totalW / 2)
            let topY = f.maxY - 28
            codexPanel.setFrame(NSRect(x: startX, y: topY, width: leftW, height: 22), display: true)
            agyPanel.setFrame(NSRect(x: startX + leftW + gap, y: topY, width: rightW, height: 22), display: true)
        }

        codexPanel.orderFrontRegardless()
        agyPanel.orderFrontRegardless()
        if popoverPanel.isVisible {
            positionPopover(animate: true)
        }
    }

    private func syncDisplayChrome() {
        statusItem.button?.title = store.menuBarTitle
        if let modeSub = statusItem.menu?.item(withTitle: "显示模式")?.submenu {
            for mi in modeSub.items {
                mi.state = (mi.representedObject as? String) == store.displayMode.rawValue ? .on : .off
            }
        }
        repositionBadges()
    }

    @objc func selectDisplayMode(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let mode = HUDDisplayMode(rawValue: raw) {
            store.setDisplayMode(mode)
        }
    }

    @objc func togglePopover() {
        if popoverPanel.isVisible {
            hidePopover()
        } else {
            showPopover()
        }
    }

    private func dismissPopoverIfOutside(_ mouse: NSPoint) {
        guard popoverPanel.isVisible else { return }
        if popoverPanel.frame.contains(mouse) { return }
        if codexPanel.isVisible && codexPanel.frame.contains(mouse) { return }
        if agyPanel.isVisible && agyPanel.frame.contains(mouse) { return }
        if floatingPanel.isVisible && floatingPanel.frame.contains(mouse) { return }
        hidePopover()
    }

    @objc private func handlePopoverResignKey() {
        if popoverPanel.isVisible {
            hidePopover()
        }
    }

    private func positionPopover(animate: Bool = false) {
        guard let screen = targetScreen else { return }
        popoverPanel.contentView?.layoutSubtreeIfNeeded()
        let fitting = popoverPanel.contentView?.fittingSize ?? NSSize(width: 372, height: 240)
        let width: CGFloat = 372
        let height = max(195, min(460, ceil(fitting.height)))
        var originX: CGFloat
        var originY: CGFloat
        if store.displayMode == .floating && floatingPanel.isVisible {
            let pf = floatingPanel.frame
            let hostScreen = NSScreen.screens.first(where: { $0.frame.intersects(pf) }) ?? screen
            let vf = hostScreen.visibleFrame
            originX = min(max(pf.midX - width / 2, vf.minX + 8), vf.maxX - width - 8)
            // Open below the floating orb if there's room, otherwise open cleanly above it
            if pf.minY - 8 - height >= vf.minY {
                originY = pf.minY - 8 - height
            } else {
                originY = min(pf.maxY + 8, vf.maxY - height - 8)
            }
        } else if let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea {
            let centerX = (left.maxX + right.minX) / 2
            let topY = min(left.minY, right.minY) - 6
            originX = centerX - width / 2
            originY = topY - height
        } else {
            originX = screen.visibleFrame.midX - width / 2
            originY = screen.visibleFrame.maxY - 34 - height
        }
        let targetFrame = NSRect(x: floor(originX), y: floor(originY), width: width, height: height)
        popoverPanel.setFrame(targetFrame, display: true, animate: animate)
    }

    private func showPopover() {
        positionPopover(animate: false)
        popoverPanel.makeKeyAndOrderFront(nil)
        store.popoverOpen = true
    }

    private func hidePopover() {
        popoverPanel.orderOut(nil)
        store.popoverOpen = false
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
        editMenu.addItem(NSMenuItem.separator())
        editMenu.addItem(NSMenuItem(title: "开始听写…", action: Selector(("startDictation:")), keyEquivalent: ""))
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
        let config = WKWebViewConfiguration()
        config.userContentController.add(speechController, name: "nativeSpeech")
        let webView = WKWebView(frame: win.contentView?.bounds ?? .zero, configuration: config)
        speechController.webView = webView
        webView.uiDelegate = self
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

    // Support opening external target="_blank" links from WKWebView in the default browser
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openWorkbench()
        return true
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
