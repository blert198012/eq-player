import AVFoundation
import CryptoKit
import UIKit

/// The song files. Two places: a cache for songs that were only played (about 1 GB, oldest dropped
/// first, and iOS may clear it), and "saved" for library songs and imported files, which stay on the
/// phone until they leave the library.
final class Songs {
    static let shared = Songs()

    /// Download progress, 0...1, by song key. Called on the main thread.
    var onProgress: ((String, Double) -> Void)?

    /// The beginning of a song that is still downloading, as a playable file. Long mixes start with this.
    /// Called on the main thread, only for the song the player is waiting for (`wanted`).
    var onBeginning: ((String, URL) -> Void)?
    private var wantedKey = ""
    var wanted: String {
        get { locked { wantedKey } }
        set { locked { wantedKey = newValue } }
    }

    private let fm = FileManager.default
    private let lock = NSLock()
    private var inflight: [String: Task<URL, Error>] = [:]
    private var saved: [String: URL] = [:]          // file name (without extension) -> file
    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 30
        c.httpMaximumConnectionsPerHost = 6
        return URLSession(configuration: c)
    }()
    private let cacheDir: URL
    private let savedDir: URL
    private let tmpDir: URL
    static let exts = ["m4a", "mp3", "mp4", "aac", "wav", "flac", "caf", "aiff", "aif"]

    private init() {
        cacheDir = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("eqp-audio", isDirectory: true)
        savedDir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("songs", isDirectory: true)
        tmpDir = fm.temporaryDirectory.appendingPathComponent("eqp-dl", isDirectory: true)
        try? fm.removeItem(at: tmpDir)                // half-finished downloads from last time
        for d in [cacheDir, savedDir, tmpDir] { try? fm.createDirectory(at: d, withIntermediateDirectories: true) }
        var v = URLResourceValues(); v.isExcludedFromBackup = true
        var s = savedDir; try? s.setResourceValues(v)
        for u in (try? fm.contentsOfDirectory(at: savedDir, includingPropertiesForKeys: nil)) ?? [] where Songs.exts.contains(u.pathExtension) {
            saved[u.deletingPathExtension().lastPathComponent] = u
        }
    }

    private func locked<T>(_ f: () throws -> T) rethrows -> T { lock.lock(); defer { lock.unlock() }; return try f() }

    static func key(_ t: [String: Any]) -> String { (t["key"] as? String) ?? (t["url"] as? String) ?? "" }
    static func imported(_ key: String) -> Bool { key.hasPrefix("file:") }
    private func name(_ key: String) -> String {
        (Songs.imported(key) ? "f-" : "") + SHA256.hash(data: Data(key.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: Finding and saving

    func isSaved(_ key: String) -> Bool { let n = name(key); return locked { saved[n] != nil } }

    /// A song that is already on the phone.
    func find(_ key: String) -> URL? {
        let n = name(key)
        if let u = locked({ saved[n] }), fm.fileExists(atPath: u.path) { return u }
        for e in Songs.exts {
            let u = cacheDir.appendingPathComponent(n + "." + e)
            if fm.fileExists(atPath: u.path) {
                try? fm.setAttributes([.modificationDate: Date()], ofItemAtPath: u.path)
                return u
            }
        }
        return nil
    }

    /// Moves a song out of the cache so nothing clears it.
    func save(_ key: String) throws {
        if isSaved(key) { return }
        guard let u = find(key) else { throw ResolverError(message: "The song isn't on this phone") }
        let to = savedDir.appendingPathComponent(name(key) + "." + u.pathExtension)
        try locked {
            if fm.fileExists(atPath: to.path) { try fm.removeItem(at: to) }
            try fm.moveItem(at: u, to: to)
            saved[name(key)] = to
        }
    }

    /// Songs that left the library go back to the cache; imported files are only removed with `delete`.
    func unsaveAll(except keys: Set<String>) {
        let keep = Set(keys.map { name($0) })
        locked {
            for (n, u) in saved where !n.hasPrefix("f-") && !keep.contains(n) {
                let to = cacheDir.appendingPathComponent(u.lastPathComponent)
                try? fm.removeItem(at: to)
                try? fm.moveItem(at: u, to: to)
                try? fm.removeItem(at: savedDir.appendingPathComponent(n + ".jpg"))
                saved[n] = nil
            }
        }
    }

    /// Removes a song's file completely (an imported file, or a damaged one).
    func delete(_ key: String) {
        let n = name(key)
        locked {
            if let u = saved[n] { try? fm.removeItem(at: u); saved[n] = nil }
            try? fm.removeItem(at: savedDir.appendingPathComponent(n + ".jpg"))
            for e in Songs.exts { try? fm.removeItem(at: cacheDir.appendingPathComponent(n + "." + e)) }
        }
    }

    // MARK: Covers for saved songs, so they show without a connection

    func artwork(_ key: String) -> Data? { try? Data(contentsOf: savedDir.appendingPathComponent(name(key) + ".jpg")) }

    func saveArtwork(_ key: String, _ data: Data) {
        guard let img = UIImage(data: data), img.size.width > 0, img.size.height > 0 else { return }
        let side: CGFloat = 480, s = side / min(img.size.width, img.size.height)
        let f = UIGraphicsImageRendererFormat(); f.scale = 1; f.opaque = true
        let out = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: f).jpegData(withCompressionQuality: 0.8) { _ in
            let w = img.size.width * s, h = img.size.height * s
            img.draw(in: CGRect(x: (side - w) / 2, y: (side - h) / 2, width: w, height: h))
        }
        try? out.write(to: savedDir.appendingPathComponent(name(key) + ".jpg"), options: .atomic)
    }

    func fetchArtwork(_ t: [String: Any]) async {
        let k = Songs.key(t)
        guard artwork(k) == nil, let s = t["art"] as? String, let u = URL(string: s),
              let (d, r) = try? await session.data(from: u), (r as? HTTPURLResponse)?.statusCode == 200 else { return }
        saveArtwork(k, d)
    }

    // MARK: Storage

    func bytes() -> (saved: Int, cache: Int) { (size(savedDir), size(cacheDir)) }
    private func size(_ d: URL) -> Int {
        ((try? fm.contentsOfDirectory(at: d, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
            .reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0) }
    }
    func clearCache(except playing: URL?) {
        for u in (try? fm.contentsOfDirectory(at: cacheDir, includingPropertiesForKeys: nil)) ?? [] where u.lastPathComponent != playing?.lastPathComponent {
            try? fm.removeItem(at: u)
        }
    }

    // MARK: Importing files

    /// Copies one audio file into the app and reads its title, artist and cover.
    func importFile(_ src: URL) async throws -> [String: Any] {
        let key = "file:" + UUID().uuidString, n = name(key)
        let ext = src.pathExtension.lowercased()
        let tmp = tmpDir.appendingPathComponent(n + "." + (ext.isEmpty ? "m4a" : ext))
        try? fm.removeItem(at: tmp)
        try fm.copyItem(at: src, to: tmp)
        let size = (try? tmp.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0

        let meta = AVURLAsset(url: tmp).commonMetadata
        let text = { (id: AVMetadataIdentifier) -> String in
            (AVMetadataItem.metadataItems(from: meta, filteredByIdentifier: id).first?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        var title = text(.commonIdentifierTitle), artist = text(.commonIdentifierArtist)
        let cover = AVMetadataItem.metadataItems(from: meta, filteredByIdentifier: .commonIdentifierArtwork).first?.dataValue
        if title.isEmpty {
            // "Artist - Title [abcdefghijk].m4a" -> title and artist
            var base = src.deletingPathExtension().lastPathComponent.replacingOccurrences(of: "_", with: " ")
            base = base.replacingOccurrences(of: "\\s*\\[[\\w-]{11}\\]$", with: "", options: .regularExpression)
            if artist.isEmpty, let r = base.range(of: " - ") {
                artist = String(base[..<r.lowerBound]); title = String(base[r.upperBound...])
            } else { title = base }
        }

        let ready = try await Songs.makePlayable(tmp, expected: 0)
        let e = Songs.exts.contains(ready.pathExtension) ? ready.pathExtension : "m4a"
        let to = savedDir.appendingPathComponent(n + "." + e)
        try fm.moveItem(at: ready, to: to)
        locked { saved[n] = to }
        if let c = cover { saveArtwork(key, c) }
        let f = try AVAudioFile(forReading: to)
        return ["key": key, "title": title, "artist": artist, "local": true, "full": true, "file": src.lastPathComponent, "size": size,
                "dur": Double(f.length) / f.processingFormat.sampleRate]
    }

    // MARK: Downloading

    func fetch(_ t: [String: Any]) async throws -> URL {
        let key = Songs.key(t)
        if let u = find(key) { return u }
        if Songs.imported(key) { throw ResolverError(message: "This file isn't on this phone anymore") }
        let n = name(key)
        let task = locked { () -> Task<URL, Error> in
            // A download that is already running is shared (the next song being fetched, then tapped).
            if let running = inflight[n] { return running }
            let made = Task<URL, Error> { [self] in
                defer { locked { inflight[n] = nil } }
                return try await download(t, name: n)
            }
            inflight[n] = made
            return made
        }
        return try await task.value
    }

    private struct RefusedError: Error { let via: String }

    private func download(_ t: [String: Any], name n: String) async throws -> URL {
        // YouTube sometimes refuses a song's audio and serves it a moment later. Try another client first, and
        // when that doesn't work either, start over as a new visitor. The last try is the same song on SoundCloud.
        var track = t
        var skip: [String] = []
        for attempt in 0..<5 {
            do { return try await downloadOnce(track, name: n) }
            catch {
                let via = (error as? RefusedError)?.via
                if attempt == 0, via != nil, track["yt"] == nil, track["sc"] != nil {
                    // SoundCloud's addresses only work for a while: asking again gets new ones. Once is enough.
                    continue
                }
                guard track["yt"] != nil, attempt < 4, via != nil || !skip.isEmpty else {
                    throw via == nil ? error : ResolverError(message: "The audio server refused this song")
                }
                if attempt == 3 {
                    NSLog("[songs] refused every time, looking on SoundCloud")
                    track["away"] = true
                } else if let via = via, attempt != 1 {
                    NSLog("[songs] %@ refused, trying another way", via)
                    skip.append(via)
                    track["fresh"] = nil
                } else {
                    NSLog("[songs] refused again, starting over")
                    skip = []
                    track["fresh"] = true
                    try await Task.sleep(nanoseconds: 1_000_000_000)
                }
                track["skip"] = skip
            }
        }
        throw ResolverError(message: "The audio server refused this song")
    }

    private func downloadOnce(_ t: [String: Any], name n: String) async throws -> URL {
        let key = Songs.key(t)
        guard let r = try await Resolver.shared.call("resolve", t) as? [String: Any],
              let parts = r["parts"] as? [String], !parts.isEmpty else {
            throw ResolverError(message: "No audio found for this song")
        }
        let headers = (r["headers"] as? [String: Any]) ?? [:]
        let via = r["via"] as? String ?? ""
        NSLog("[songs] %@ via %@, %d part(s)", t["title"] as? String ?? "?", via, parts.count)
        let part = tmpDir.appendingPathComponent(n + ".part")
        try? fm.removeItem(at: part)
        fm.createFile(atPath: part.path, contents: nil)
        let out = try FileHandle(forWritingTo: part)
        var mime = ""
        let dur = (r["dur"] as? NSNumber)?.doubleValue ?? (t["dur"] as? NSNumber)?.doubleValue ?? 0
        let began = Date(), making = Flag()
        var made = 0, nextAt = 10.0
        do {
            // Pieces are written in order as they arrive. The first comes alone, so a slow connection can start
            // playing it soon; then up to 6 at once.
            var waiting: [Int: Data] = [:], next = 0, asked = 0, done = 0
            try await withThrowingTaskGroup(of: (Int, Data, String).self) { group in
                func ask() {
                    guard asked < parts.count else { return }
                    let j = asked, p = parts[j]; asked += 1
                    group.addTask { let (d, m) = try await self.piece(p, headers: headers, via: via); return (j, d, m) }
                }
                ask()
                while let (j, d, m) = try await group.next() {
                    done += 1
                    if j == 0 { mime = m }
                    waiting[j] = d
                    while let w = waiting.removeValue(forKey: next) { try out.write(contentsOf: w); next += 1 }
                    let p = Double(next) / Double(parts.count)
                    DispatchQueue.main.async { self.onProgress?(key, p) }
                    while asked < parts.count, asked - done < min(6, done + 1) { ask() }
                    // Taking a while: hand over what is here, and again each time it has doubled.
                    let secs = dur * p
                    if next < parts.count, secs >= nextAt, Date().timeIntervalSince(began) > 0.8, !making.on, self.wanted == key {
                        made += 1
                        nextAt = secs * 2
                        let e = (r["ext"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? Songs.ext(mime: mime, url: parts[0])
                        let copy = tmpDir.appendingPathComponent("\(n)-\(made)-\(UUID().uuidString.prefix(6)).\(e)")
                        guard (try? fm.copyItem(at: part, to: copy)) != nil else { continue }
                        making.on = true
                        Task.detached(priority: .userInitiated) {
                            let ready = await Songs.beginning(copy, secs: secs)
                            making.on = false
                            if let u = ready { DispatchQueue.main.async { self.onBeginning?(key, u) } }
                        }
                    }
                }
            }
            try out.close()
        } catch {
            try? out.close()
            try? fm.removeItem(at: part)
            throw error
        }

        var ext = (r["ext"] as? String) ?? ""
        if ext.isEmpty { ext = Songs.ext(mime: mime, url: parts[0]) }
        let whole = tmpDir.appendingPathComponent(n + "." + ext)
        try? fm.removeItem(at: whole)
        try fm.moveItem(at: part, to: whole)
        // Lengths from YouTube and SoundCloud are exact, so a short file means a broken download.
        let expected = via == "direct" ? 0 : (r["dur"] as? NSNumber)?.doubleValue ?? 0
        let ready = try await Songs.makePlayable(whole, expected: expected)
        let final = cacheDir.appendingPathComponent(n + "." + ready.pathExtension)
        try? fm.removeItem(at: final)
        try fm.moveItem(at: ready, to: final)        // only complete, playable files get this far
        trim()
        return final
    }

    #if DEBUG && targetEnvironment(simulator)
    /// A test leaves this file to see what the app does when every song is refused. Never part of the real app.
    private var refuseAll: Bool { FileManager.default.fileExists(atPath: "/tmp/eqp-refuse") }
    #else
    private let refuseAll = false
    #endif

    /// One piece of a song, tried up to three times. A 403 means the server wants a token from that client.
    private func piece(_ p: String, headers: [String: Any], via: String) async throws -> (Data, String) {
        guard let url = URL(string: p) else { throw ResolverError(message: "bad audio address") }
        if refuseAll { throw RefusedError(via: via) }
        var req = URLRequest(url: url)
        for (k, v) in headers { req.setValue("\(v)", forHTTPHeaderField: k) }
        var lastError: Error = ResolverError(message: "download failed")
        for attempt in 0..<3 {
            do {
                let (data, resp) = try await session.data(for: req)
                let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
                if code == 200 || code == 206 {
                    return (data, (resp as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? "")
                }
                if code == 403 { throw RefusedError(via: via) }
                lastError = ResolverError(message: "Audio server answered \(code)")
                if code == 404 || code == 410 { break }
            } catch let e as RefusedError {
                throw e
            } catch {
                if Task.isCancelled { throw error }
                lastError = error
            }
            try await Task.sleep(nanoseconds: UInt64(400_000_000 * (attempt + 1)))
        }
        throw lastError
    }

    static func ext(mime: String, url: String) -> String {
        let m = mime.lowercased()
        if m.contains("mpeg") || m.contains("mp3") { return "mp3" }
        if m.contains("mp4") || m.contains("m4a") { return "mp4" }
        if m.contains("aac") { return "aac" }
        if m.contains("wav") { return "wav" }
        if m.contains("flac") { return "flac" }
        if m.contains("aiff") { return "aiff" }
        let e = (URL(string: url)?.pathExtension ?? "").lowercased()
        return exts.contains(e) ? e : "mp4"
    }

    private static func readable(_ url: URL, expected: Double) -> Bool {
        guard let f = try? AVAudioFile(forReading: url), f.length > 0 else { return false }
        return expected <= 0 || Double(f.length) / f.processingFormat.sampleRate > expected * 0.9
    }

    /// YouTube and SoundCloud send audio in streaming-style MP4 pieces that AVAudioFile can't always
    /// read directly; AVFoundation can, so rewrap (or, failing that, re-encode) them as a normal .m4a.
    static func makePlayable(_ url: URL, expected: Double) async throws -> URL {
        if readable(url, expected: expected) { return url }
        let fm = FileManager.default
        let out = url.deletingPathExtension().appendingPathExtension("conv.m4a")
        for preset in [AVAssetExportPresetPassthrough, AVAssetExportPresetAppleM4A] {
            try? fm.removeItem(at: out)
            guard let ex = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: preset) else { continue }
            ex.outputURL = out
            ex.outputFileType = .m4a
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in ex.exportAsynchronously { c.resume() } }
            if ex.status == .completed, readable(out, expected: expected) {
                try? fm.removeItem(at: url)
                return out
            }
            NSLog("[songs] export %@ failed: %@", preset, ex.error?.localizedDescription ?? "too short or unreadable")
        }
        try? fm.removeItem(at: out)
        try? fm.removeItem(at: url)
        throw ResolverError(message: "This song's audio format can't be played")
    }

    /// Makes a playable file from the first part of a download, about `secs` long. MP4 pieces that aren't complete yet
    /// are cut off.
    private static func beginning(_ url: URL, secs: Double) async -> URL? {
        let fm = FileManager.default
        guard ["mp4", "m4a"].contains(url.pathExtension) else {
            // Some files state the length of the whole song at the start; those have to wait for the rest.
            if let f = try? AVAudioFile(forReading: url), f.length > 0, Double(f.length) / f.processingFormat.sampleRate < secs * 1.3 + 10 { return url }
            try? fm.removeItem(at: url)
            return nil
        }
        let out = url.deletingPathExtension().appendingPathExtension("part.m4a")
        defer { try? fm.removeItem(at: url) }
        guard trimMP4(url), let ex = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: AVAssetExportPresetPassthrough) else { return nil }
        ex.outputURL = out
        ex.outputFileType = .m4a
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in ex.exportAsynchronously { c.resume() } }
        if ex.status == .completed, readable(out, expected: 0) { return out }
        NSLog("[songs] can't start early: %@", ex.error?.localizedDescription ?? "unreadable")
        try? fm.removeItem(at: out)
        return nil
    }

    /// Cuts an unfinished streaming MP4 after its last complete piece of audio, and blanks the index that
    /// lists pieces which aren't there yet.
    private static func trimMP4(_ url: URL) -> Bool {
        guard let h = try? FileHandle(forUpdating: url) else { return false }
        defer { try? h.close() }
        guard let end = try? h.seekToEnd() else { return false }
        var at: UInt64 = 0, good: UInt64 = 0
        while at + 16 <= end {
            guard (try? h.seek(toOffset: at)) != nil, let head = try? h.read(upToCount: 16), head.count == 16 else { break }
            let b = [UInt8](head)
            var size = b[0..<4].reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
            let type = String(decoding: b[4..<8], as: UTF8.self)
            if size == 1 { size = b[8..<16].reduce(UInt64(0)) { $0 << 8 | UInt64($1) } }
            if size < 8 || at + size > end { break }
            if type == "sidx" {
                guard (try? h.seek(toOffset: at + 4)) != nil, (try? h.write(contentsOf: Data("free".utf8))) != nil else { return false }
            }
            at += size
            if type == "mdat" { good = at }
        }
        return good > 0 && (try? h.truncate(atOffset: good)) != nil
    }

    /// Keep the cache under about 1 GB, dropping the songs played longest ago.
    private func trim() {
        guard let items = try? fm.contentsOfDirectory(at: cacheDir, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey]) else { return }
        var files = items.compactMap { u -> (URL, Int, Date)? in
            guard let v = try? u.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey]) else { return nil }
            return (u, v.fileSize ?? 0, v.contentModificationDate ?? .distantPast)
        }
        var total = files.reduce(0) { $0 + $1.1 }
        files.sort { $0.2 < $1.2 }
        for f in files where total > 1_000_000_000 {
            try? fm.removeItem(at: f.0)
            total -= f.1
        }
    }
}

/// A yes/no shared between the download and the task that prepares its beginning.
private final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var v = false
    var on: Bool {
        get { lock.lock(); defer { lock.unlock() }; return v }
        set { lock.lock(); v = newValue; lock.unlock() }
    }
}

/// Keeps the library's songs on the phone. The page sends the full list it wants kept; missing songs
/// are downloaded one at a time, and downloading picks up again when the connection returns or the app
/// is opened. Used on the main thread only.
final class Keeper {
    static let shared = Keeper()
    var onEvent: (([String: Any]) -> Void)?
    private var wanted: [[String: Any]] = []
    private var tries: [String: Int] = [:]
    private var busy = false

    private init() {
        Net.shared.onBack = { [weak self] in self?.tries.removeAll(); self?.pump() }
    }

    func keep(_ tracks: [[String: Any]], retry: Bool) -> [String: Any] {
        wanted = tracks
        if retry { tries.removeAll() }
        let keys = tracks.map { Songs.key($0) }
        Songs.shared.unsaveAll(except: Set(keys))
        // Songs that were just played are already in the cache: keep those files at once.
        for k in keys where !Songs.shared.isSaved(k) && Songs.shared.find(k) != nil { try? Songs.shared.save(k) }
        pump()
        return ["saved": keys.filter { Songs.shared.isSaved($0) }]
    }

    private func pump() {
        guard !busy, Net.shared.online,
              let t = wanted.first(where: { let k = Songs.key($0); return !Songs.imported(k) && !Songs.shared.isSaved(k) && (tries[k] ?? 0) < 2 }) else { return }
        busy = true
        let k = Songs.key(t)
        tries[k, default: 0] += 1
        onEvent?(["type": "save", "key": k, "state": "loading"])
        let bg = BackgroundTask("save song")
        Task.detached(priority: .utility) {
            var failure: Error?
            do { _ = try await Songs.shared.fetch(t) } catch { failure = error }
            await Songs.shared.fetchArtwork(t)
            DispatchQueue.main.async { [failure] in
                self.busy = false
                // It may have left the library while downloading; then it simply stays in the cache.
                if self.wanted.contains(where: { Songs.key($0) == k }) {
                    var err = failure
                    if err == nil { do { try Songs.shared.save(k) } catch { err = error } }
                    if let err = err {
                        NSLog("[keeper] %@: %@", k, err.localizedDescription)
                        if (self.tries[k] ?? 0) >= 2 || !Net.shared.online { self.onEvent?(["type": "save", "key": k, "state": "failed"]) }
                    } else { self.onEvent?(["type": "save", "key": k, "state": "saved"]) }
                }
                bg.end()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.pump() }
            }
        }
    }
}

/// Asks iOS for time to finish something after the app goes to the background.
final class BackgroundTask {
    private var id = UIBackgroundTaskIdentifier.invalid
    /// Call on the main thread.
    init(_ name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in self?.end() }
    }
    func end() {
        // iOS ends the app if this isn't done by the time its expiration handler returns, so no hop to the main queue.
        guard Thread.isMainThread else { DispatchQueue.main.async { self.end() }; return }
        if id != .invalid { UIApplication.shared.endBackgroundTask(id); id = .invalid }
    }
}
