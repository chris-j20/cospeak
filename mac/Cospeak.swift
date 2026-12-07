import AppKit
import WebKit

@MainActor
@main
final class CospeakApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private let address = URL(string: "http://127.0.0.1:8825/")!
    private var window: NSWindow!
    private var webView: WKWebView!
    private var startup: Task<Void, Never>?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        installMenu()
        let configuration = WKWebViewConfiguration()
        configuration.limitsNavigationsToAppBoundDomains = true
        configuration.userContentController.add(self, name: "cospeakAppearance")
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1050, height: 720),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Cospeak"
        window.contentMinSize = NSSize(width: 340, height: 440)
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("CospeakWorkspace")
        window.makeKeyAndOrderFront(nil)
        reload()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        startup?.cancel()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "cospeakAppearance")
    }

    @objc private func reload() {
        startup?.cancel()
        startup = Task {
            for attempt in 0..<25 {
                guard !Task.isCancelled else { return }
                if await serverIsReady() {
                    let destination = webView.url.flatMap { local($0) ? $0 : nil } ?? address
                    webView.load(URLRequest(url: destination))
                    return
                }
                if attempt == 0 {
                    let launch = Process()
                    launch.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                    launch.arguments = ["kickstart", "gui/\(getuid())/nz.j20.cospeak"]
                    launch.standardOutput = FileHandle.nullDevice
                    launch.standardError = FileHandle.nullDevice
                    try? launch.run()
                }
                try? await Task.sleep(for: .milliseconds(250))
            }
            webView.load(URLRequest(url: address))
        }
    }

    private func serverIsReady() async -> Bool {
        let request = URLRequest(url: address.appendingPathComponent("api/status"), timeoutInterval: 1)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return result["service"] as? String == "Cospeak"
    }

    private func local(_ url: URL) -> Bool {
        url.scheme == address.scheme && url.host == address.host && url.port == address.port
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == address.scheme, origin.host == address.host,
              origin.port == address.port, let appearance = message.body as? String else { return }
        switch appearance {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        case "system": NSApp.appearance = nil
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload && (local(url) || url.scheme == "blob") {
            decisionHandler(.download)
        } else if local(url) || url.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            if action.navigationType == .linkActivated, url.scheme == "https" { NSWorkspace.shared.open(url) }
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(disposition.lowercased().hasPrefix("attachment") ? .download : .allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url, local(url) else { return }
        NSLog("Cospeak workspace loaded")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        webView.loadHTMLString("""
            <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
            <style>html{color-scheme:light dark}body{font:15px -apple-system;margin:32px}h1{font-size:23px}</style>
            <h1>Cospeak couldn’t connect</h1><p>Choose View → Reload to reconnect to your local workspace.</p>
            """, baseURL: nil)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let isLocal = origin.protocol == address.scheme && origin.host == address.host && origin.port == address.port
        decisionHandler(isLocal && frame.isMainFrame && type == .microphone ? .prompt : .deny)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.navigationType == .linkActivated, let url = action.request.url, local(url) || url.scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }

    @objc private func openInBrowser() { NSWorkspace.shared.open(address) }

    private func installMenu() {
        let menu = NSMenu()
        func section(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let submenu = NSMenu(title: title)
            menu.addItem(item)
            item.submenu = submenu
            return submenu
        }
        section("Cospeak").addItem(withTitle: "Quit Cospeak", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = section("Edit")
        for (title, action, key) in [("Undo", "undo:", "z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"),
                                     ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let view = section("View")
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
        view.addItem(withTitle: "Open in Browser", action: #selector(openInBrowser), keyEquivalent: "").target = self
        let windows = section("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = menu
        NSApp.windowsMenu = windows
    }

    static func main() {
        let app = NSApplication.shared
        let delegate = CospeakApp()
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
