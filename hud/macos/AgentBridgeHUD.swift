import AppKit
import QuartzCore
import SwiftUI
import WebKit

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

struct BridgeMessage: Decodable, Identifiable {
    let id: String
    let fromPeerId: String
    let toPeerId: String
    let text: String
    let status: String
    let approvalReason: String?
    let modeName: String?
}

struct BridgeState: Decodable {
    let activeModeId: String
    let activeMode: BridgeMode
    let globalRequireApproval: Bool
    let modes: [BridgeMode]
    let peers: [BridgePeer]
    let pendingApprovals: [BridgeMessage]
    let recentMessages: [BridgeMessage]
}

@MainActor
final class BridgeStore: ObservableObject {
    @Published var state: BridgeState?
    @Published var connected: Bool = false
    @Published var expanded: Bool = false

    let baseURL = URL(string: ProcessInfo.processInfo.environment["AGENT_BRIDGE_URL"] ?? "http://127.0.0.1:4789")!
    private var timer: Timer?

    init() {
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refresh() }
        }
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
                        self.expanded = true
                    }
                }
            } else {
                Task { @MainActor in
                    self.connected = false
                }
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

struct AgentRingBadge: View {
    let icon: String
    let color: Color
    let isBusy: Bool
    let pulse: Bool

    var body: some View {
        ZStack {
            Circle()
                .stroke(color.opacity(isBusy ? 0.85 : 0.28), lineWidth: isBusy ? 2.0 : 1.2)
                .frame(width: 22, height: 22)
                .scaleEffect(isBusy && pulse ? 1.14 : 1.0)
                .opacity(isBusy && pulse ? 0.55 : 1.0)
                .animation(
                    isBusy
                        ? .easeInOut(duration: 0.95).repeatForever(autoreverses: true)
                        : .default,
                    value: pulse
                )
            Circle()
                .fill(color.opacity(isBusy ? 0.24 : 0.12))
                .frame(width: 19, height: 19)
            Image(systemName: icon)
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(isBusy ? color : color.opacity(0.75))
        }
    }
}

struct FloatingHUDView: View {
    @ObservedObject var store: BridgeStore
    var onResize: (Bool) -> Void
    var onOpenWorkbench: () -> Void
    var onOpenInBrowser: () -> Void
    @State private var pulse = false

    private var agyBusy: Bool {
        (store.state?.peers ?? []).contains { $0.client == "antigravity" && $0.state == "running" }
    }

    private var codexBusy: Bool {
        (store.state?.peers ?? []).contains { $0.client == "codex" && ($0.state == "running" || $0.state == "active") }
    }

    private var liveSessions: [BridgePeer] {
        let all = store.state?.peers ?? []
        let active = all.filter { $0.state == "running" || $0.state == "active" }
        return Array((active.isEmpty ? all : active).prefix(3))
    }

    private var statusText: String {
        if !store.connected { return "离线" }
        if let pending = store.state?.pendingApprovals.count, pending > 0 {
            return "\(pending) 待审批"
        }
        if agyBusy && codexBusy { return "双端对话中" }
        if agyBusy { return "Agy 对话中…" }
        if codexBusy { return "Codex 活跃" }
        return store.state?.activeMode.name ?? "就绪"
    }

    private var statusTextColor: Color {
        if !store.connected { return .red }
        if (store.state?.pendingApprovals.count ?? 0) > 0 { return .orange }
        if agyBusy || codexBusy { return .green }
        return .white.opacity(0.85)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Compact HUD Pill Bar (always visible, click anywhere on bar to toggle)
            HStack(spacing: 8) {
                AgentRingBadge(icon: "sparkles", color: Color(red: 0.38, green: 0.65, blue: 1.0), isBusy: agyBusy, pulse: pulse)
                AgentRingBadge(icon: "terminal", color: Color(red: 0.25, green: 0.80, blue: 0.45), isBusy: codexBusy, pulse: pulse)

                Text(statusText)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(statusTextColor)
                    .lineLimit(1)

                if store.state?.globalRequireApproval == true {
                    Image(systemName: "checkmark.shield.fill")
                        .font(.system(size: 11))
                        .foregroundColor(.orange)
                        .help("全局审批已开启")
                }

                Spacer(minLength: 4)

                Image(systemName: store.expanded ? "chevron.up" : "chevron.down")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundColor(.white.opacity(0.65))
                    .frame(width: 20, height: 20)
                    .background(Color.white.opacity(0.08))
                    .clipShape(Circle())
            }
            .padding(.horizontal, 11)
            .frame(height: 42)
            .contentShape(Rectangle())
            .onTapGesture {
                store.expanded.toggle()
                onResize(store.expanded)
            }
            .onAppear { pulse = true }

            if store.expanded, let st = store.state {
                Divider().background(Color.white.opacity(0.12))

                VStack(alignment: .leading, spacing: 10) {
                    // Pending Approval Cards (top priority)
                    if !st.pendingApprovals.isEmpty {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 8) {
                                ForEach(st.pendingApprovals) { msg in
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text("审批：\(msg.fromPeerId) → \(msg.toPeerId)")
                                            .font(.system(size: 11, weight: .bold))
                                            .foregroundColor(.orange)
                                        ScrollView {
                                            Text(msg.text)
                                                .font(.system(size: 11))
                                                .foregroundColor(.white.opacity(0.92))
                                                .frame(maxWidth: .infinity, alignment: .leading)
                                        }
                                        .frame(maxHeight: 68)
                                        HStack {
                                            Spacer()
                                            Button("拒绝") { store.decide(messageId: msg.id, decision: "reject") }
                                                .buttonStyle(.bordered)
                                                .tint(.red)
                                            Button("放行") { store.decide(messageId: msg.id, decision: "approve") }
                                                .buttonStyle(.borderedProminent)
                                                .tint(.green)
                                        }
                                    }
                                    .padding(8)
                                    .background(Color.orange.opacity(0.14))
                                    .cornerRadius(9)
                                }
                            }
                        }
                        .frame(maxHeight: 135)
                    }

                    // Active / Live Sessions strip (Agent HUD style)
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text("正在对话 / 最近活跃")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundColor(.white.opacity(0.55))
                            Spacer()
                            Text("\(st.peers.count) 个会话")
                                .font(.system(size: 10))
                                .foregroundColor(.white.opacity(0.45))
                        }
                        ForEach(liveSessions) { peer in
                            Button(action: { onOpenWorkbench() }) {
                                HStack(spacing: 8) {
                                    Circle()
                                        .fill(peer.state == "running" ? Color.green : (peer.state == "active" ? Color.blue : Color.gray.opacity(0.5)))
                                        .frame(width: 6, height: 6)
                                    Text(peer.client == "antigravity" ? "Agy" : "Codex")
                                        .font(.system(size: 10, weight: .bold))
                                        .foregroundColor(peer.client == "antigravity" ? Color(red: 0.45, green: 0.72, blue: 1.0) : Color(red: 0.35, green: 0.85, blue: 0.52))
                                        .frame(width: 34, alignment: .leading)
                                    Text(peer.title ?? peer.sessionId)
                                        .font(.system(size: 11.5))
                                        .foregroundColor(.white.opacity(0.92))
                                        .lineLimit(1)
                                    Spacer(minLength: 4)
                                    if peer.state == "running" {
                                        Text("对话中")
                                            .font(.system(size: 9.5, weight: .semibold))
                                            .foregroundColor(.green)
                                    }
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 6)
                                .background(Color.white.opacity(0.06))
                                .cornerRadius(8)
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    // Two-level mode switcher: Free Chat vs Collaboration (+ sub-modes)
                    let isCollab = st.activeModeId != "free"
                    let collabModes = st.modes.filter { $0.id != "free" }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Button("自由对话") {
                                store.setMode("free")
                            }
                            .font(.system(size: 11, weight: !isCollab ? .bold : .regular))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(!isCollab ? Color.white.opacity(0.22) : Color.white.opacity(0.07))
                            .foregroundColor(.white)
                            .clipShape(Capsule())
                            .buttonStyle(.plain)

                            Button("协作模式") {
                                if !isCollab {
                                    store.setMode(collabModes.first?.id ?? "review")
                                }
                            }
                            .font(.system(size: 11, weight: isCollab ? .bold : .regular))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(isCollab ? Color.blue.opacity(0.45) : Color.white.opacity(0.07))
                            .foregroundColor(.white)
                            .clipShape(Capsule())
                            .buttonStyle(.plain)
                        }

                        if isCollab {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 5) {
                                    ForEach(collabModes) { mode in
                                        Button(mode.name) {
                                            store.setMode(mode.id)
                                        }
                                        .font(.system(size: 10.5, weight: mode.id == st.activeModeId ? .semibold : .regular))
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 3)
                                        .background(mode.id == st.activeModeId ? Color.blue.opacity(0.38) : Color.white.opacity(0.08))
                                        .foregroundColor(.white)
                                        .clipShape(Capsule())
                                        .buttonStyle(.plain)
                                    }
                                }
                            }
                        }
                    }

                    // Bottom bar: High-contrast Global Approval toggle + Workbench button
                    HStack(spacing: 8) {
                        Button(action: {
                            store.setGlobalApproval(!st.globalRequireApproval)
                        }) {
                            HStack(spacing: 6) {
                                ZStack(alignment: st.globalRequireApproval ? .trailing : .leading) {
                                    Capsule()
                                        .fill(st.globalRequireApproval ? Color.orange : Color.white.opacity(0.22))
                                        .frame(width: 28, height: 15)
                                    Circle()
                                        .fill(Color.white)
                                        .frame(width: 11, height: 11)
                                        .padding(2)
                                }
                                .animation(.easeInOut(duration: 0.15), value: st.globalRequireApproval)

                                Text(st.globalRequireApproval ? "全局审批：开" : "全局审批：关")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundColor(st.globalRequireApproval ? .orange : .white.opacity(0.72))
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(st.globalRequireApproval ? Color.orange.opacity(0.18) : Color.white.opacity(0.06))
                            .overlay(
                                Capsule()
                                    .stroke(st.globalRequireApproval ? Color.orange.opacity(0.7) : Color.white.opacity(0.15), lineWidth: 1)
                            )
                            .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)

                        Spacer()

                        Button(action: { onOpenInBrowser() }) {
                            Image(systemName: "safari")
                                .font(.system(size: 11, weight: .semibold))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 4)
                                .background(Color.white.opacity(0.10))
                                .foregroundColor(.white.opacity(0.88))
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .help("在浏览器打开 \(store.baseURL.absoluteString)")

                        Button(action: { onOpenWorkbench() }) {
                            Text("打开工作台")
                                .font(.system(size: 11, weight: .semibold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(Color.blue.opacity(0.32))
                                .foregroundColor(.white)
                                .clipShape(Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(11)
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(
            ZStack {
                VisualEffectBackground()
                Color(red: 0.08, green: 0.10, blue: 0.14).opacity(0.88)
            }
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .stroke(Color.white.opacity(0.22), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .onChange(of: store.expanded) { _, newVal in
            onResize(newVal)
        }
    }
}

@MainActor
final class HUDAppDelegate: NSObject, NSApplicationDelegate {
    var panel: NSPanel!
    var workbenchWindow: NSWindow?
    var workbenchWebView: WKWebView?
    var statusItem: NSStatusItem!
    var store: BridgeStore!

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Single-instance guard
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

        // Menu bar icon
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.title = "⚡Bridge"
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "显示 / 隐藏悬浮条", action: #selector(togglePanel), keyEquivalent: "h"))
        menu.addItem(NSMenuItem(title: "打开工作台窗口", action: #selector(openWorkbench), keyEquivalent: "w"))
        menu.addItem(NSMenuItem(title: "强制刷新工作台", action: #selector(reloadWorkbench), keyEquivalent: "r"))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "在浏览器打开 (\(store.baseURL.absoluteString))", action: #selector(openInBrowser), keyEquivalent: "o"))
        menu.addItem(NSMenuItem(title: "复制本地地址", action: #selector(copyLocalURL), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "退出 Agent Bridge", action: #selector(quit), keyEquivalent: "q"))
        statusItem.menu = menu

        // Always-on-top frosted floating NSPanel
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
        let initialRect = NSRect(x: screenFrame.maxX - 246, y: screenFrame.maxY - 54, width: 230, height: 42)
        panel = NSPanel(
            contentRect: initialRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.level = .floating
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovableByWindowBackground = true

        let rootView = FloatingHUDView(
            store: store,
            onResize: { [weak self] expanded in
                self?.resizePanel(expanded: expanded)
            },
            onOpenWorkbench: { [weak self] in
                self?.openWorkbench()
            },
            onOpenInBrowser: { [weak self] in
                self?.openInBrowser()
            }
        )
        panel.contentView = NSHostingView(rootView: rootView)
        panel.orderFront(nil)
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
        let reloadMenuItem = NSMenuItem(title: "Reload Workbench", action: #selector(reloadWorkbench), keyEquivalent: "r")
        reloadMenuItem.target = self
        viewMenu.addItem(reloadMenuItem)
        let browserMenuItem = NSMenuItem(title: "在浏览器打开 (\(store.baseURL.absoluteString))", action: #selector(openInBrowser), keyEquivalent: "o")
        browserMenuItem.target = self
        viewMenu.addItem(browserMenuItem)
        let copyURLMenuItem = NSMenuItem(title: "复制本地地址", action: #selector(copyLocalURL), keyEquivalent: "C")
        copyURLMenuItem.target = self
        viewMenu.addItem(copyURLMenuItem)
        viewMenu.addItem(NSMenuItem.separator())
        viewMenu.addItem(NSMenuItem(title: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"))
        viewItem.submenu = viewMenu
        mainMenu.addItem(viewItem)

        NSApp.mainMenu = mainMenu
    }

    private func resizePanel(expanded: Bool) {
        let hasApprovals = !(store.state?.pendingApprovals.isEmpty ?? true)
        let newWidth: CGFloat = expanded ? 336 : 230
        let newHeight: CGFloat = expanded ? (hasApprovals ? 395 : 265) : 42
        var frame = panel.frame
        let topY = frame.maxY
        let rightX = frame.maxX
        frame.size = NSSize(width: newWidth, height: newHeight)
        frame.origin.y = topY - newHeight
        frame.origin.x = rightX - newWidth

        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.18
            ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
            panel.animator().setFrame(frame, display: true)
        }
    }

    @objc func togglePanel() {
        if panel.isVisible { panel.orderOut(nil) } else { panel.orderFront(nil) }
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

    @objc func reloadWorkbench() {
        workbenchWebView?.reloadFromOrigin()
    }

    @objc func openInBrowser() {
        NSWorkspace.shared.open(store.baseURL)
    }

    @objc func copyLocalURL() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(store.baseURL.absoluteString, forType: .string)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panel.orderFront(nil)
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
