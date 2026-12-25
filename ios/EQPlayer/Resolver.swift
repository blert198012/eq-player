import Foundation
import JavaScriptCore

struct ResolverError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Runs resolver.js (search and "where is this song's audio") in JavaScriptCore inside the app.
/// Its network requests go through URLSession, so there are no browser CORS limits, and it keeps
/// working while the app plays in the background.
final class Resolver {
    static let shared = Resolver()
    private let queue = DispatchQueue(label: "eqp.resolver")
    private var ctx: JSContext!
    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 20
        return URLSession(configuration: c)
    }()

    private init() {
        queue.sync { self.setUp() }
    }

    private func setUp() {
        guard let c = JSContext() else { return }
        c.exceptionHandler = { _, e in NSLog("[resolver] JS exception: %@", e?.toString() ?? "?") }
        let log: @convention(block) (String) -> Void = { NSLog("[resolver] %@", $0) }
        c.setObject(log, forKeyedSubscript: "nativeLog" as NSString)
        let http: @convention(block) (String, JSValue, JSValue) -> Void = { [weak self] json, done, fail in
            self?.http(json, done: done, fail: fail)
        }
        c.setObject(http, forKeyedSubscript: "nativeHttp" as NSString)
        c.evaluateScript(Updater.shared.text("resolver.js"), withSourceURL: URL(string: "eqp://resolver.js"))
        if c.objectForKeyedSubscript("EQR")?.isObject != true {       // a downloaded copy that doesn't run: use the one in the app
            c.evaluateScript(Updater.shared.bundled("resolver.js"), withSourceURL: URL(string: "eqp://resolver.js"))
        }
        ctx = c
    }

    private func http(_ json: String, done: JSValue, fail: JSValue) {
        guard let data = json.data(using: .utf8),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let s = o["url"] as? String, let url = URL(string: s) else {
            fail.call(withArguments: ["bad request"]); return
        }
        var req = URLRequest(url: url)
        req.httpMethod = (o["method"] as? String) ?? "GET"
        req.timeoutInterval = (o["timeout"] as? NSNumber)?.doubleValue ?? 15
        for (k, v) in (o["headers"] as? [String: Any]) ?? [:] { req.setValue("\(v)", forHTTPHeaderField: k) }
        if let b = o["body"] as? String { req.httpBody = b.data(using: .utf8) }
        session.dataTask(with: req) { [weak self] data, resp, err in
            self?.queue.async {
                if let err = err { fail.call(withArguments: [err.localizedDescription]); return }
                let h = resp as? HTTPURLResponse
                let d = data ?? Data()
                let text = String(data: d, encoding: .utf8) ?? String(decoding: d, as: UTF8.self)
                done.call(withArguments: [[
                    "status": h?.statusCode ?? 0,
                    "body": text,
                    "url": h?.url?.absoluteString ?? s,
                    "type": h?.value(forHTTPHeaderField: "Content-Type") ?? "",
                    "range": h?.value(forHTTPHeaderField: "Content-Range") ?? ""
                ] as [String: Any]])
            }
        }.resume()
    }

    /// Calls EQR.call(name, json) and returns the parsed JSON result.
    func call(_ name: String, _ arg: Any) async throws -> Any {
        let argData = try JSONSerialization.data(withJSONObject: arg)
        let argJson = String(data: argData, encoding: .utf8) ?? "{}"
        let out: String = try await withCheckedThrowingContinuation { cont in
            queue.async {
                guard let ctx = self.ctx,
                      let eqr = ctx.objectForKeyedSubscript("EQR"), !eqr.isUndefined,
                      let promise = eqr.invokeMethod("call", withArguments: [name, argJson]) else {
                    cont.resume(throwing: ResolverError(message: "resolver not loaded")); return
                }
                var finished = false
                let ok: @convention(block) (JSValue) -> Void = { v in
                    if finished { return }; finished = true
                    cont.resume(returning: v.toString() ?? "null")
                }
                let bad: @convention(block) (JSValue) -> Void = { e in
                    if finished { return }; finished = true
                    let msg = e.objectForKeyedSubscript("message")?.toString() ?? e.toString() ?? "failed"
                    cont.resume(throwing: ResolverError(message: msg))
                }
                promise.invokeMethod("then", withArguments: [JSValue(object: ok, in: ctx) as Any, JSValue(object: bad, in: ctx) as Any])
            }
        }
        return try JSONSerialization.jsonObject(with: Data(out.utf8), options: [.fragmentsAllowed])
    }
}
