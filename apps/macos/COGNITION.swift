// COGNITION — native macOS shell.
//
// A small AppKit application that owns the lifecycle of the local COGNITION server and shows
// the interface in a WKWebView. It never exposes the server beyond 127.0.0.1, signs in through the
// same single-use claim flow as the command-line launcher, keeps navigation on the local origin,
// and stops the server it started when it quits.

import AppKit
import WebKit

let port = ProcessInfo.processInfo.environment["COGNITION_PORT"] ?? "7099"
let base = "http://127.0.0.1:\(port)"
let dataDir: URL = {
    if let h = ProcessInfo.processInfo.environment["COGNITION_HOME"] { return URL(fileURLWithPath: h) }
    return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/COGNITION")
}()

final class ServerController {
    private(set) var process: Process?
    private var logHandle: FileHandle?

    func findNode() -> String? {
        let env = ProcessInfo.processInfo.environment
        var candidates = [env["COGNITION_NODE"], "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].compactMap { $0 }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        for dir in ["\(home)/.volta/bin/node", "\(home)/.local/bin/node"] { candidates.append(dir) }
        if let nvm = try? FileManager.default.contentsOfDirectory(atPath: "\(home)/.nvm/versions/node") {
            for v in nvm.sorted(by: >) { candidates.append("\(home)/.nvm/versions/node/\(v)/bin/node") }
        }
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    func healthy(timeout: TimeInterval = 1.5) -> Bool {
        guard let url = URL(string: "\(base)/api/health") else { return false }
        var req = URLRequest(url: url)
        req.timeoutInterval = timeout
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            if let d = data, (resp as? HTTPURLResponse)?.statusCode == 200, let s = String(data: d, encoding: .utf8), s.contains("\"cognition\"") { ok = true }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + timeout + 0.5)
        return ok
    }

    /// Starts the bundled server unless one is already answering. Returns an error message on failure.
    func start() -> String? {
        if healthy() { return nil }
        guard let node = findNode() else {
            return "COGNITION needs Node.js 24 or newer. Install it (for example `brew install node`) and open COGNITION again."
        }
        guard let res = Bundle.main.resourceURL?.appendingPathComponent("app") else { return "The application bundle is incomplete." }
        let server = res.appendingPathComponent("server.mjs").path
        guard FileManager.default.fileExists(atPath: server) else { return "The application bundle is missing its server." }
        try? FileManager.default.createDirectory(at: dataDir.appendingPathComponent("logs"), withIntermediateDirectories: true)
        let logURL = dataDir.appendingPathComponent("logs/server.log")
        if !FileManager.default.fileExists(atPath: logURL.path) { FileManager.default.createFile(atPath: logURL.path, contents: nil) }
        logHandle = try? FileHandle(forWritingTo: logURL)
        logHandle?.seekToEndOfFile()

        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = ["--disable-warning=ExperimentalWarning", server]
        var env = ProcessInfo.processInfo.environment
        env["COGNITION_WEB_DIST"] = res.appendingPathComponent("web").path
        env["COGNITION_NO_BROWSER"] = "1"
        env["COGNITION_PORT"] = port
        p.environment = env
        p.standardOutput = logHandle
        p.standardError = logHandle
        do { try p.run() } catch { return "Could not start the COGNITION service: \(error.localizedDescription)" }
        process = p
        for _ in 0..<60 {
            if healthy(timeout: 0.5) { return nil }
            if !p.isRunning { return "The COGNITION service stopped during startup. Details are in \(logURL.path)." }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return "The COGNITION service did not start within 15 seconds. Details are in \(logURL.path)."
    }

    /// Mints a single-use sign-in URL using the owner token that only this user account can read.
    func claimURL() -> URL? {
        let tokenURL = dataDir.appendingPathComponent("owner.token")
        guard let token = try? String(contentsOf: tokenURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: "\(base)/api/auth/claim-code") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.timeoutInterval = 3
        let sem = DispatchSemaphore(value: 0)
        var result: URL?
        URLSession.shared.dataTask(with: req) { data, _, _ in
            if let d = data, let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let s = obj["url"] as? String { result = URL(string: s) }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 4)
        return result
    }

    func stop() {
        guard let p = process, p.isRunning else { return }
        p.terminate() // SIGTERM → graceful shutdown in the server
        let deadline = Date().addingTimeInterval(3)
        while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
        if p.isRunning { kill(p.processIdentifier, SIGKILL) }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let server = ServerController()

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "COGNITION"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = NSColor(red: 8/255, green: 11/255, blue: 18/255, alpha: 1)
        window.minSize = NSSize(width: 760, height: 560)
        window.setFrameAutosaveName("COGNITION.main")
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        web.loadHTMLString(Self.splash, baseURL: nil)

        DispatchQueue.global(qos: .userInitiated).async {
            let err = self.server.start()
            let url = err == nil ? self.server.claimURL() : nil
            DispatchQueue.main.async {
                if let e = err { self.fail(e); return }
                guard let u = url else { self.fail("COGNITION started, but signing in failed. Quit and open it again."); return }
                self.web.load(URLRequest(url: u))
            }
        }
    }

    func fail(_ message: String) {
        let a = NSAlert()
        a.messageText = "COGNITION couldn’t start"
        a.informativeText = message
        a.alertStyle = .warning
        a.addButton(withTitle: "Quit")
        a.runModal()
        NSApp.terminate(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { server.stop() }

    // Keep the web view on the local origin; open everything else in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if url.scheme == "about" || url.absoluteString.hasPrefix(base) { return decisionHandler(.allow) }
        if url.scheme == "http" || url.scheme == "https" || url.scheme == "mailto" { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, !url.absoluteString.hasPrefix(base) { NSWorkspace.shared.open(url) }
        return nil
    }

    // Microphone access is granted only to the local COGNITION origin (push-to-talk).
    @available(macOS 12.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host == "127.0.0.1" && type == .microphone ? .prompt : .deny)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
    }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let app = NSMenu()
        app.addItem(withTitle: "About COGNITION", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide COGNITION", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(.separator())
        app.addItem(withTitle: "Quit COGNITION", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app

        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit

        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "View")
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        let fs = view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fs.keyEquivalentModifierMask = [.control, .command]
        viewItem.submenu = view

        let winItem = NSMenuItem(); main.addItem(winItem)
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winItem.submenu = win
        NSApp.windowsMenu = win
        NSApp.mainMenu = main
    }

    @objc func reload() { web.reload() }

    static let splash = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;background:#080B12;color:#7F8AA0;font:13px -apple-system,system-ui,sans-serif;display:grid;place-items:center}
    p{letter-spacing:.02em}
    </style></head><body><p>Starting COGNITION…</p></body></html>
    """
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
app.run()
