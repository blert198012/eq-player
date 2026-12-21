import UIKit
import WebKit

/// Shows the EQ Player web app (index.html, bundled in the app) and connects it to the native
/// player and resolver through window.webkit.messageHandlers.eqp.
final class WebViewController: UIViewController, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    private var web: WKWebView!
    // The page gets this address so YouTube's embedded player (the last-resort fallback) accepts it
    // and so saved settings and playlists stay in one place.
    private let baseURL = URL(string: "https://blert198012.github.io/eq-player/")!

    override func loadView() {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "eqp")
        cfg.userContentController.addUserScript(WKUserScript(source: "window.EQP_NATIVE = 1;", injectionTime: .atDocumentStart, forMainFrameOnly: true))

        let w = WKWebView(frame: .zero, configuration: cfg)
        let bg = UIColor(red: 0x16 / 255, green: 0x16 / 255, blue: 0x16 / 255, alpha: 1)
        w.isOpaque = false
        w.backgroundColor = bg
        w.scrollView.backgroundColor = bg
        w.scrollView.contentInsetAdjustmentBehavior = .never
        w.allowsBackForwardNavigationGestures = false
        w.navigationDelegate = self
        w.uiDelegate = self
        if #available(iOS 16.4, *) { w.isInspectable = true }
        web = w
        view = w

        Player.shared.onEvent = { [weak self] e in self?.send(e) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        load()
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    private func load() {
        web.loadHTMLString(Updater.shared.text("index.html"), baseURL: baseURL)
    }

    private func send(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.eqpNative && window.eqpNative(\(json))", completionHandler: nil)
    }

    // MARK: Messages from the page

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let b = message.body as? [String: Any], let cmd = b["cmd"] as? String else {
            replyHandler(nil, "bad message"); return
        }
        let p = Player.shared
        let num = { (k: String) -> NSNumber? in b[k] as? NSNumber }
        switch cmd {
        case "search":
            Task {
                do {
                    let r = try await Resolver.shared.call("search", b)
                    DispatchQueue.main.async { replyHandler(r, nil) }
                } catch {
                    DispatchQueue.main.async { replyHandler(nil, error.localizedDescription) }
                }
            }
        case "warm":
            Task { _ = try? await Resolver.shared.call("warm", [String: Any]()) }
            replyHandler(true, nil)
        case "play":
            p.play(queue: (b["queue"] as? [[String: Any]]) ?? [], index: num("index")?.intValue ?? 0)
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
        case "state": replyHandler(p.state(), nil)
        default: replyHandler(nil, "unknown command \(cmd)")
        }
    }

    // MARK: Links

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { decisionHandler(.allow); return }
        let isMain = action.targetFrame?.isMainFrame ?? true
        let web = ["http", "https", "about", "blob", "data"].contains(scheme)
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
        load()
    }
}
