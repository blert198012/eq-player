import AVFoundation
import CryptoKit
import MediaPlayer
import UIKit

/// Plays songs natively through AVAudioEngine with the same 8-band EQ, bass and treble shelves and
/// headroom as the web app, so playback keeps going with the screen locked and the EQ is always on.
/// Songs are downloaded to a cache first (the next song in the queue is fetched while the current one
/// plays), then played from the file. All methods are called on the main thread.
final class Player {
    static let shared = Player()

    /// Events for the web page: state updates, track changes, failures.
    var onEvent: (([String: Any]) -> Void)?

    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private let eq = AVAudioUnitEQ(numberOfBands: 10)
    private let limiter = AVAudioUnitEffect(audioComponentDescription: AudioComponentDescription(
        componentType: kAudioUnitType_Effect, componentSubType: kAudioUnitSubType_PeakLimiter,
        componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0))
    private var format: AVAudioFormat?

    private var file: AVAudioFile?
    private var seekBase: Double = 0
    private var gen = 0          // bumps when the track changes: stale loads are ignored
    private var segGen = 0       // bumps when a segment is rescheduled: stale "finished" callbacks are ignored
    private(set) var playing = false
    private var loading = false
    private var queue: [[String: Any]] = []
    private var index = -1
    private var repeatMode = "off"   // off, all (loop the list), one (loop the song)
    private var timer: Timer?
    private var artwork: (url: String, image: UIImage)?

    private static let freqs: [Float] = [65, 125, 300, 750, 2000, 4000, 8000, 16000]

    private init() {
        engine.attach(node)
        engine.attach(eq)
        engine.attach(limiter)
        for (i, f) in Player.freqs.enumerated() {
            let b = eq.bands[i]
            b.frequency = f
            b.filterType = i == 0 ? .lowShelf : i == 7 ? .highShelf : .parametric
            b.bandwidth = 1.17          // octaves; same shape as the web app's Q = 1.2
            b.gain = 0
            b.bypass = false
        }
        eq.bands[8].filterType = .lowShelf; eq.bands[8].frequency = 90; eq.bands[8].bypass = false     // bass knob
        eq.bands[9].filterType = .highShelf; eq.bands[9].frequency = 7000; eq.bands[9].bypass = false  // treble knob
        if let saved = UserDefaults.standard.dictionary(forKey: "eqp-eq") { setEQ(saved, save: false) }
        connect(AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!)
        setUpSessionObservers()
        setUpRemoteCommands()
    }

    // MARK: EQ

    func setEQ(_ v: [String: Any], save: Bool = true) {
        let g = (v["g"] as? [Any])?.map { ($0 as? NSNumber)?.floatValue ?? 0 } ?? []
        for i in 0..<8 { eq.bands[i].gain = i < g.count ? clamp(g[i], -24, 24) : 0 }
        eq.bands[8].gain = clamp((v["bass"] as? NSNumber)?.floatValue ?? 0, -24, 24)
        eq.bands[9].gain = clamp((v["treble"] as? NSNumber)?.floatValue ?? 0, -24, 24)
        eq.globalGain = clamp((v["pre"] as? NSNumber)?.floatValue ?? 0, -40, 24)
        if save {
            UserDefaults.standard.set(["g": g.map { Double($0) }, "bass": Double(eq.bands[8].gain),
                                       "treble": Double(eq.bands[9].gain), "pre": Double(eq.globalGain)], forKey: "eqp-eq")
        }
    }
    private func clamp(_ x: Float, _ a: Float, _ b: Float) -> Float { max(a, min(b, x.isFinite ? x : 0)) }

    // MARK: Engine

    private func connect(_ fmt: AVAudioFormat) {
        if let f = format, f.sampleRate == fmt.sampleRate, f.channelCount == fmt.channelCount, engine.isRunning { return }
        if engine.isRunning { engine.stop() }
        engine.disconnectNodeOutput(node)
        engine.disconnectNodeOutput(eq)
        engine.disconnectNodeOutput(limiter)
        engine.connect(node, to: eq, format: fmt)
        engine.connect(eq, to: limiter, format: fmt)
        engine.connect(limiter, to: engine.mainMixerNode, format: fmt)
        format = fmt
        engine.prepare()
    }

    private func startEngine() throws {
        try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
        try AVAudioSession.sharedInstance().setActive(true)
        if !engine.isRunning { try engine.start() }
    }

    private var duration: Double {
        guard let f = file else { return (current?["dur"] as? NSNumber)?.doubleValue ?? 0 }
        return Double(f.length) / f.processingFormat.sampleRate
    }

    private var currentTime: Double {
        guard file != nil else { return 0 }
        if let nt = node.lastRenderTime, let pt = node.playerTime(forNodeTime: nt), pt.sampleRate > 0 {
            return min(duration, seekBase + Double(pt.sampleTime) / pt.sampleRate)
        }
        return seekBase
    }

    private var current: [String: Any]? { index >= 0 && index < queue.count ? queue[index] : nil }

    private func schedule(from t: Double) {
        guard let f = file else { return }
        let sr = f.processingFormat.sampleRate
        let start = AVAudioFramePosition(max(0, min(t, duration - 0.25)) * sr)
        let count = AVAudioFrameCount(max(0, f.length - start))
        segGen += 1
        let my = segGen
        node.stop()
        seekBase = Double(start) / sr
        guard count > 0 else { return }
        node.scheduleSegment(f, startingFrame: start, frameCount: count, at: nil, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async { self?.segmentFinished(my) }
        }
    }

    private func segmentFinished(_ my: Int) {
        guard my == segGen, playing else { return }
        if repeatMode == "one" {
            schedule(from: 0)
            node.play()
            changed()
            return
        }
        start(at: nextIndex)
    }

    /// The song after this one: wraps to the top when repeating the list.
    private var nextIndex: Int {
        if index + 1 < queue.count { return index + 1 }
        return repeatMode == "all" && !queue.isEmpty ? 0 : index + 1
    }

    // MARK: Queue control (called from the page and the lock screen)

    func play(queue q: [[String: Any]], index i: Int) {
        queue = q
        start(at: i)
    }

    /// Reorders the upcoming songs (shuffle on/off) without interrupting the one playing.
    func setQueue(_ q: [[String: Any]], index i: Int) {
        guard i >= 0, i < q.count else { return }
        queue = q
        index = i
        prefetchNext()
        changed()
    }

    func setRepeat(_ m: String) { repeatMode = ["all", "one"].contains(m) ? m : "off" }

    func pause() {
        guard file != nil else { return }
        seekBase = currentTime
        segGen += 1
        node.stop()          // stop + reschedule on resume keeps the position exact
        playing = false
        engine.pause()
        changed()
    }

    func resume() {
        guard file != nil else {
            if current != nil { start(at: index) }
            return
        }
        do {
            try startEngine()
            schedule(from: seekBase)
            node.play()
            playing = true
        } catch { NSLog("[player] resume: %@", error.localizedDescription) }
        changed()
    }

    func toggle() { playing ? pause() : resume() }

    func seek(_ t: Double) {
        guard file != nil else { return }
        let was = playing
        schedule(from: t)
        if was { node.play() }
        changed()
    }

    func next() { start(at: nextIndex) }
    func prev() { if currentTime > 3 { seek(0) } else { start(at: max(0, index - 1)) } }

    func stop() {
        gen += 1
        segGen += 1
        node.stop()
        playing = false
        loading = false
        file = nil
        if engine.isRunning { engine.pause() }
        timer?.invalidate(); timer = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func start(at i: Int) {
        guard i >= 0, i < queue.count else {
            stop()
            onEvent?(["type": "ended"])
            return
        }
        index = i
        let t = queue[i]
        if (t["local"] as? Bool) == true {
            // Songs imported into the page's own storage play in the page.
            stop()
            onEvent?(["type": "handoff", "i": i])
            return
        }
        gen += 1
        let my = gen
        segGen += 1
        node.stop()
        file = nil
        playing = false
        loading = true
        seekBase = 0
        changed()
        loadArtwork(t)

        // Keep the app awake while the song downloads, even if the screen is locked.
        let bg = BackgroundTask()
        bg.id = UIApplication.shared.beginBackgroundTask { bg.end() }
        Task.detached(priority: .userInitiated) {
            do {
                let url = try await Cache.shared.fetch(t)
                DispatchQueue.main.async {
                    guard my == self.gen else { return }
                    do { try self.startFile(url) } catch { self.failed(i, error) }
                    bg.end()
                }
            } catch {
                DispatchQueue.main.async {
                    if my == self.gen { self.failed(i, error) }
                    bg.end()
                }
            }
        }
    }

    private func startFile(_ url: URL) throws {
        let f = try AVAudioFile(forReading: url)
        file = f
        connect(f.processingFormat)
        try startEngine()
        schedule(from: 0)
        node.play()
        playing = true
        loading = false
        changed()
        prefetchNext()
    }

    private func prefetchNext() {
        var j = index + 1
        while j < queue.count, (queue[j]["local"] as? Bool) == true { j += 1 }
        guard j < queue.count else { return }
        let t = queue[j]
        Task.detached(priority: .utility) { _ = try? await Cache.shared.fetch(t) }
    }

    private func failed(_ i: Int, _ error: Error) {
        loading = false
        playing = false
        NSLog("[player] failed: %@", error.localizedDescription)
        onEvent?(["type": "failed", "i": i, "key": queue[i]["key"] ?? "", "msg": error.localizedDescription])
        // With the app in the background the page can't decide, so move on by ourselves.
        if UIApplication.shared.applicationState != .active {
            let my = gen
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { if my == self.gen { self.start(at: i + 1) } }
        }
    }

    // MARK: State for the page and the lock screen

    func state() -> [String: Any] {
        ["type": "state", "i": index, "key": current?["key"] ?? "", "playing": playing, "loading": loading,
         "time": currentTime, "dur": duration]
    }

    private func changed() {
        onEvent?(state())
        updateNowPlaying()
        if playing, timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                if UIApplication.shared.applicationState == .active { self.onEvent?(self.state()) }
            }
        } else if !playing, !loading {
            timer?.invalidate(); timer = nil
        }
    }

    private func updateNowPlaying() {
        guard let t = current else { return }
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: t["title"] as? String ?? "",
            MPMediaItemPropertyArtist: t["artist"] as? String ?? "",
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: currentTime,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0
        ]
        if let a = artwork, a.url == artURL(t) {
            let img = a.image
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func artURL(_ t: [String: Any]) -> String {
        (t["artBig"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (t["art"] as? String ?? "")
    }

    private func loadArtwork(_ t: [String: Any]) {
        let s = artURL(t)
        guard !s.isEmpty, artwork?.url != s, let url = URL(string: s) else { return }
        URLSession.shared.dataTask(with: url) { data, _, _ in
            guard let data = data, let img = UIImage(data: data) else { return }
            DispatchQueue.main.async {
                self.artwork = (s, img)
                self.updateNowPlaying()
            }
        }.resume()
    }

    private func setUpRemoteCommands() {
        let cc = MPRemoteCommandCenter.shared()
        cc.playCommand.addTarget { [weak self] _ in self?.resume(); return .success }
        cc.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success }
        cc.togglePlayPauseCommand.addTarget { [weak self] _ in self?.toggle(); return .success }
        cc.nextTrackCommand.addTarget { [weak self] _ in self?.next(); return .success }
        cc.previousTrackCommand.addTarget { [weak self] _ in self?.prev(); return .success }
        cc.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self?.seek(e.positionTime)
            return .success
        }
    }

    private func setUpSessionObservers() {
        let nc = NotificationCenter.default
        nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
            guard let self = self, let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                if self.playing { self.seekBase = self.currentTime; self.playing = false; self.resumeAfterInterruption = true; self.changed() }
            } else {
                let opts = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                if opts.contains(.shouldResume), self.resumeAfterInterruption { self.resume() }
                self.resumeAfterInterruption = false
            }
        }
        nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] n in
            guard let raw = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
            self?.pause()   // headphones unplugged
        }
        nc.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            guard let self = self, let f = self.file else { return }
            let t = self.currentTime, was = self.playing
            self.format = nil
            self.connect(f.processingFormat)
            self.seekBase = t
            if was { self.resume() }
        }
    }
    private var resumeAfterInterruption = false
}

final class BackgroundTask {
    var id = UIBackgroundTaskIdentifier.invalid
    func end() {
        DispatchQueue.main.async {
            if self.id != .invalid { UIApplication.shared.endBackgroundTask(self.id); self.id = .invalid }
        }
    }
}

/// Downloads songs into Caches/eqp-audio and makes sure AVAudioFile can read them.
final class Cache {
    static let shared = Cache()
    private let lock = NSLock()
    private var inflight: [String: Task<URL, Error>] = [:]
    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 30
        return URLSession(configuration: c)
    }()
    let dir: URL = {
        let d = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("eqp-audio", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()
    private let exts = ["conv.m4a", "m4a", "mp3", "mp4", "aac", "wav", "flac", "caf", "aiff"]

    private func name(_ key: String) -> String {
        SHA256.hash(data: Data(key.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    func fetch(_ t: [String: Any]) async throws -> URL {
        let key = (t["key"] as? String) ?? (t["url"] as? String) ?? UUID().uuidString
        let n = name(key)
        for e in exts {
            let u = dir.appendingPathComponent(n + "." + e)
            if FileManager.default.fileExists(atPath: u.path) {
                try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: u.path)
                return u
            }
        }
        let task = claim(n) { Task<URL, Error> { try await self.download(t, name: n) } }
        defer { release(n) }
        return try await task.value
    }

    /// The running download for a song, or a new one (so a prefetch and a tap share one download).
    private func claim(_ n: String, make: () -> Task<URL, Error>) -> Task<URL, Error> {
        lock.lock(); defer { lock.unlock() }
        if let running = inflight[n] { return running }
        let task = make()
        inflight[n] = task
        return task
    }
    private func release(_ n: String) {
        lock.lock(); defer { lock.unlock() }
        inflight[n] = nil
    }

    private func download(_ t: [String: Any], name n: String) async throws -> URL {
        // If YouTube refuses the audio partway, ask the resolver again without that client.
        var track = t
        var skip: [String] = []
        for attempt in 0..<3 {
            do { return try await downloadOnce(track, name: n) }
            catch let e as RefusedError where track["yt"] != nil && attempt < 2 {
                NSLog("[cache] %@ refused, trying another way", e.via)
                skip.append(e.via)
                track["skip"] = skip
            }
        }
        throw ResolverError(message: "YouTube refused this song's audio")
    }

    private struct RefusedError: Error { let via: String }

    private func downloadOnce(_ t: [String: Any], name n: String) async throws -> URL {
        guard let r = try await Resolver.shared.call("resolve", t) as? [String: Any],
              let parts = r["parts"] as? [String], !parts.isEmpty else {
            throw ResolverError(message: "No audio found for this song")
        }
        NSLog("[cache] %@ via %@, %d part(s)", t["title"] as? String ?? "?", r["via"] as? String ?? "?", parts.count)
        let headers = (r["headers"] as? [String: Any]) ?? [:]
        let tmp = dir.appendingPathComponent(n + ".part")
        try? FileManager.default.removeItem(at: tmp)
        FileManager.default.createFile(atPath: tmp.path, contents: nil)
        let out = try FileHandle(forWritingTo: tmp)
        let via = r["via"] as? String ?? ""
        var mime = ""
        do {
            // Fetch up to 6 pieces at once, then write them in order.
            var i = 0
            while i < parts.count {
                let batch = Array(i..<min(parts.count, i + 6))
                var got: [Int: (Data, String)] = [:]
                try await withThrowingTaskGroup(of: (Int, Data, String).self) { group in
                    for j in batch {
                        let p = parts[j]
                        group.addTask { let (d, m) = try await self.piece(p, headers: headers, via: via); return (j, d, m) }
                    }
                    for try await (j, d, m) in group { got[j] = (d, m) }
                }
                for j in batch {
                    guard let g = got[j] else { throw ResolverError(message: "download failed") }
                    if j == 0 { mime = g.1 }
                    out.write(g.0)
                }
                i += batch.count
            }
            try out.close()
        } catch {
            try? out.close()
            try? FileManager.default.removeItem(at: tmp)
            throw error
        }

        var ext = (r["ext"] as? String) ?? ""
        if ext.isEmpty { ext = Cache.ext(mime: mime, url: parts[0]) }
        let raw = dir.appendingPathComponent(n + "." + ext)
        try? FileManager.default.removeItem(at: raw)
        try FileManager.default.moveItem(at: tmp, to: raw)
        let expected = (r["dur"] as? NSNumber)?.doubleValue ?? 0
        let final = try await Cache.makePlayable(raw, expected: expected)
        trim()
        return final
    }

    /// One piece of a song, tried up to three times. A 403 means YouTube wants a token from that client.
    private func piece(_ p: String, headers: [String: Any], via: String) async throws -> (Data, String) {
        guard let url = URL(string: p) else { throw ResolverError(message: "bad audio address") }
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
        return ["mp3", "m4a", "mp4", "aac", "wav", "flac", "aiff", "caf"].contains(e) ? e : "mp4"
    }

    private static func readable(_ url: URL, expected: Double) -> Bool {
        guard let f = try? AVAudioFile(forReading: url), f.length > 0 else { return false }
        let d = Double(f.length) / f.processingFormat.sampleRate
        return expected <= 0 || d > expected * 0.9
    }

    /// YouTube and SoundCloud send audio in streaming-style MP4 pieces that AVAudioFile can't always
    /// read directly; AVFoundation can, so rewrap (or, failing that, re-encode) them as a normal .m4a.
    static func makePlayable(_ url: URL, expected: Double) async throws -> URL {
        if readable(url, expected: expected) { return url }
        let out = url.deletingPathExtension().appendingPathExtension("conv.m4a")
        for preset in [AVAssetExportPresetPassthrough, AVAssetExportPresetAppleM4A] {
            try? FileManager.default.removeItem(at: out)
            guard let ex = AVAssetExportSession(asset: AVURLAsset(url: url), presetName: preset) else { continue }
            ex.outputURL = out
            ex.outputFileType = .m4a
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in ex.exportAsynchronously { c.resume() } }
            if ex.status == .completed, readable(out, expected: 0) {
                try? FileManager.default.removeItem(at: url)
                return out
            }
            NSLog("[cache] export %@ failed: %@", preset, ex.error?.localizedDescription ?? "?")
        }
        try? FileManager.default.removeItem(at: out)
        try? FileManager.default.removeItem(at: url)
        throw ResolverError(message: "This song's audio format can't be played")
    }

    /// Keep the cache under about 1 GB, dropping the songs played longest ago.
    private func trim() {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey]) else { return }
        var files = items.compactMap { u -> (URL, Int, Date)? in
            guard u.pathExtension != "part", let v = try? u.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey]) else { return nil }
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
