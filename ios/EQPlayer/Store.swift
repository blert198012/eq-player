import Foundation
import Network

/// The page's settings, EQ and playlists, kept in the app's own files. WebKit may clear a page's
/// localStorage by itself, so this copy is the one that counts; it is handed back to the page at start.
final class Store {
    static let shared = Store()
    private let dir: URL = {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("store", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private func valid(_ k: String) -> Bool { k.range(of: "^eqp-[a-z0-9-]{1,30}$", options: .regularExpression) != nil }

    func set(_ k: String, _ v: String) -> Bool {
        guard valid(k) else { return false }
        do { try Data(v.utf8).write(to: dir.appendingPathComponent(k), options: .atomic); return true }
        catch { NSLog("[store] %@: %@", k, error.localizedDescription); return false }
    }

    func all() -> [String: String] {
        var out: [String: String] = [:]
        for u in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] {
            if valid(u.lastPathComponent), let s = try? String(contentsOf: u, encoding: .utf8) { out[u.lastPathComponent] = s }
        }
        return out
    }
}

/// Whether the phone has a connection, and a call when it comes back.
final class Net {
    static let shared = Net()
    private let monitor = NWPathMonitor()
    private(set) var online = true
    var onBack: (() -> Void)?

    private init() {
        monitor.pathUpdateHandler = { [weak self] p in
            let up = p.status == .satisfied
            DispatchQueue.main.async {
                guard let self = self else { return }
                let was = self.online
                self.online = up
                if up && !was { self.onBack?() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "eqp.net"))
    }
}
