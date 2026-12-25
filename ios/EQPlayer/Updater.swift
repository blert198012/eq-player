import Foundation

/// The app ships with index.html and resolver.js inside it. On each launch it also looks for newer
/// copies on the repository's main branch and keeps them for the next launch, so fixes (for example
/// when YouTube changes something) arrive without reinstalling the app.
/// A downloaded copy is used only if its "eqp-api" matches this build and its "eqp-ver" is higher.
final class Updater {
    static let shared = Updater()
    static let apiVersion = 2
    private let base = "https://raw.githubusercontent.com/blert198012/eq-player/main/"
    private let files: [(name: String, remote: String)] = [("index.html", "index.html"), ("resolver.js", "ios/EQPlayer/resolver.js")]

    private var dir: URL {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("updates", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    static func marker(_ name: String, in text: String) -> Int? {
        guard let r = text.range(of: name + ":\\s*(\\d+)", options: .regularExpression) else { return nil }
        let digits = text[r].split(whereSeparator: { !$0.isNumber })
        return digits.last.flatMap { Int($0) }
    }

    func bundled(_ name: String) -> String {
        let parts = name.split(separator: ".")
        guard let url = Bundle.main.url(forResource: String(parts[0]), withExtension: String(parts[1])),
              let s = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return s
    }

    /// The best copy of a file: a downloaded update if it is newer and compatible, else the built-in one.
    func text(_ name: String) -> String {
        let builtIn = bundled(name)
        let mine = Updater.marker("eqp-ver", in: builtIn) ?? 0
        if let s = try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8),
           Updater.marker("eqp-api", in: s) == Updater.apiVersion,
           let v = Updater.marker("eqp-ver", in: s), v > mine, Updater.whole(s) {
            return s
        }
        return builtIn
    }

    /// The last lines are there too, so it isn't half a file.
    static func whole(_ s: String) -> Bool { s.contains("</html>") || s.contains("module.exports") }

    func checkForUpdates() {
        for f in files {
            guard let url = URL(string: base + f.remote) else { continue }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
            URLSession.shared.dataTask(with: req) { data, resp, err in
                guard err == nil, (resp as? HTTPURLResponse)?.statusCode == 200, let data = data,
                      let s = String(data: data, encoding: .utf8), Updater.whole(s),
                      Updater.marker("eqp-api", in: s) == Updater.apiVersion,
                      let v = Updater.marker("eqp-ver", in: s) else { return }
                let current = Updater.marker("eqp-ver", in: self.text(f.name)) ?? 0
                if v > current { try? data.write(to: self.dir.appendingPathComponent(f.name), options: .atomic) }
            }.resume()
        }
    }
}
