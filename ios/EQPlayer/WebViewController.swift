import UIKit
import UniformTypeIdentifiers
import WebKit

/// Shows the EQ Player web app (index.html, bundled in the app) and connects it to the native
/// player and resolver through window.webkit.messageHandlers.eqp.
final class WebViewController: UIViewController, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate, UIDocumentPickerDelegate {
    private var web: WKWebView!
    // The page gets this address so YouTube's embedded player (the last-resort fallback) accepts it
    // and so saved settings and playlists stay in one place.
    private let baseURL = URL(string: "https://blert198012.github.io/eq-player/")!

    override func loadView() {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "eqp")

        let w = WKWebView(frame: .zero, configuration: cfg)
        let bg = UIColor(red: 0x14 / 255, green: 0x14 / 255, blue: 0x14 / 255, alpha: 1)
        w.isOpaque = false
        w.backgroundColor = bg
        w.scrollView.backgroundColor = bg
        w.scrollView.contentInsetAdjustmentBehavior = .never
        w.allowsBackForwardNavigationGestures = false
        w.navigationDelegate = self
        w.uiDelegate = self
        #if DEBUG
        if #available(iOS 16.4, *) { w.isInspectable = true }      // a computer may look inside only in test builds
        #endif
        web = w
        view = w

        Player.shared.onEvent = { [weak self] e in self?.send(e) }
        Keeper.shared.onEvent = { [weak self] e in self?.send(e) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        load()
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    /// Loads the page with the saved settings and playlists already in it.
    private func load() {
        let c = web.configuration.userContentController
        c.removeAllUserScripts()
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let data = (try? JSONSerialization.data(withJSONObject: ["store": Store.shared.all(), "version": v])) ?? Data("{}".utf8)
        c.addUserScript(WKUserScript(source: "window.EQP_NATIVE = \(String(decoding: data, as: UTF8.self));",
                                     injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #if DEBUG && targetEnvironment(simulator)
        c.addUserScript(WKUserScript(source: WebViewController.listen, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        #endif
        web.loadHTMLString(Updater.shared.text("index.html"), baseURL: baseURL)
    }

    private func send(_ event: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(event), let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.eqpNative && window.eqpNative(\(json))", completionHandler: nil)
    }

    #if DEBUG && targetEnvironment(simulator)
    // For the tests (ios/test.sh): a list of what the page received and of its errors, so that a tap that does
    // nothing can be explained. Never part of the real app.
    private static let listen = """
        { const log = s => webkit.messageHandlers.eqp.postMessage({cmd: 'log', s});
          for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'click'])
            addEventListener(t, e => log(`${t} ${Math.round(e.clientX)},${Math.round(e.clientY)} ${e.target.closest?.('[id]')?.id}`), true);
          let touch = 0;        // a finger that never leaves the screen; the timers also show that the page still runs
          addEventListener('pointerdown', () => { const n = ++touch;
            for (const s of [5, 60]) setTimeout(() => { if (touch === n) log(`TOUCH still down after ${s} s`); }, s * 1000); }, true);
          for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => touch++, true);
          addEventListener('error', e => log(`ERROR ${e.message} (line ${e.lineno})`));
          addEventListener('unhandledrejection', e => log(`ERROR ${e.reason}`)); }
        """
    private func log(_ s: String) {
        let file = URL(fileURLWithPath: "/tmp/eqp-shots/page.log"), line = Data("\(Date()) \(s)\n".utf8)
        guard let h = try? FileHandle(forWritingTo: file) else { try? line.write(to: file); return }
        _ = try? h.seekToEnd()
        try? h.write(contentsOf: line)
        try? h.close()
    }
    #endif

    // MARK: Messages from the page

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == baseURL.host, let b = message.body as? [String: Any], let cmd = b["cmd"] as? String else {
            replyHandler(nil, "bad message"); return
        }
        let p = Player.shared
        let num = { (k: String) -> NSNumber? in (b[k] as? NSNumber).flatMap { $0.doubleValue.isFinite ? $0 : nil } }
        switch cmd {
        case "search", "radio":
            Task {
                do {
                    let r = try await Resolver.shared.call(cmd, b)
                    DispatchQueue.main.async { replyHandler(r, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
        case "warm":
            Task { _ = try? await Resolver.shared.call("warm", [String: Any]()) }
            replyHandler(true, nil)
        case "play":
            p.play(queue: (b["queue"] as? [[String: Any]]) ?? [], index: num("index")?.intValue ?? 0, at: num("at")?.doubleValue ?? 0,
                   radio: (b["radio"] as? Bool) ?? false)
            replyHandler(true, nil)
        case "queue":
            p.setQueue((b["queue"] as? [[String: Any]]) ?? [], index: num("index")?.intValue ?? 0)
            replyHandler(true, nil)
        case "repeat": p.setRepeat(b["mode"] as? String ?? "off"); replyHandler(true, nil)
        case "pause": p.pause(); replyHandler(true, nil)
        case "resume": p.resume(); replyHandler(true, nil)
        case "seek": p.seek(num("t")?.doubleValue ?? 0); replyHandler(true, nil)
        case "next": p.next(); replyHandler(true, nil)
        case "prev": p.prev(); replyHandler(true, nil)
        case "stop": p.stop(); replyHandler(true, nil)
        case "eq": p.setEQ(b); replyHandler(true, nil)
        case "session":
            if let s = p.session() { replyHandler(s, nil) } else { replyHandler(NSNull(), nil) }
        case "store": replyHandler(Store.shared.set(b["k"] as? String ?? "", b["v"] as? String ?? ""), nil)
        case "keep":
            replyHandler(Keeper.shared.keep((b["tracks"] as? [[String: Any]]) ?? [], retry: (b["retry"] as? Bool) ?? false), nil)
        case "art":
            if let d = Songs.shared.artwork(b["key"] as? String ?? "") {
                replyHandler("data:image/jpeg;base64," + d.base64EncodedString(), nil)
            } else { replyHandler(NSNull(), nil) }
        case "delete": Songs.shared.delete(b["key"] as? String ?? ""); replyHandler(true, nil)
        case "storage":
            let s = Songs.shared.bytes()
            replyHandler(["saved": s.saved, "cache": s.cache], nil)
        case "clearCache": Songs.shared.clearCache(except: p.playingFile); replyHandler(true, nil)
        case "import": pickFiles(have: Set((b["have"] as? [String]) ?? []), reply: replyHandler)
        #if DEBUG && targetEnvironment(simulator)
        case "log": log(b["s"] as? String ?? ""); replyHandler(true, nil)
        #endif
        default: replyHandler(nil, "unknown command \(cmd)")
        }
    }

    // MARK: Importing songs from the Files app

    private var importReply: ((Any?, String?) -> Void)?
    private var importHave: Set<String> = []

    private func pickFiles(have: Set<String>, reply: @escaping (Any?, String?) -> Void) {
        finishImport([], failed: 0, skipped: 0)      // answer an earlier request that never finished
        importReply = reply
        importHave = have
        let vc = UIDocumentPickerViewController(forOpeningContentTypes: [.audio, .mpeg4Movie], asCopy: true)
        vc.allowsMultipleSelection = true
        vc.delegate = self
        present(vc, animated: true)
    }

    private func finishImport(_ items: [[String: Any]], failed: Int, skipped: Int) {
        let r: [String: Any] = ["items": items, "failed": failed, "skipped": skipped]
        importReply?(r, nil)
        importReply = nil
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finishImport([], failed: 0, skipped: 0) }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let have = importHave
        Task {
            var items: [[String: Any]] = [], failed = 0, skipped = 0
            for u in urls {
                let size = (try? u.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
                if have.contains("\(u.lastPathComponent)|\(size)") { skipped += 1; continue }
                do { items.append(try await Songs.shared.importFile(u)) } catch {
                    NSLog("[import] %@: %@", u.lastPathComponent, error.localizedDescription)
                    failed += 1
                }
                try? FileManager.default.removeItem(at: u)       // the picker's own temporary copy
            }
            DispatchQueue.main.async { [items, failed, skipped] in self.finishImport(items, failed: failed, skipped: skipped) }
        }
    }

    // MARK: Links

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { decisionHandler(.allow); return }
        let isMain = action.targetFrame?.isMainFrame ?? true
        let web = ["http", "https", "about", "blob", "data"].contains(scheme)
        // Only the app's own page may be here, because it can talk to the player: everything else opens in Safari or not at all.
        if isMain && web && action.navigationType != .linkActivated && scheme != "about" && url.host != baseURL.host {
            decisionHandler(.cancel)
            return
        }
        if !web || (isMain && action.navigationType == .linkActivated) {
            UIApplication.shared.open(url)          // other apps (a-Shell, Shortcuts) and outside links
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { UIApplication.shared.open(url) }   // target=_blank opens in Safari
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        #if DEBUG && targetEnvironment(simulator)
        log("PAGE ended by iOS, loading it again")
        #endif
        load()
    }
}
