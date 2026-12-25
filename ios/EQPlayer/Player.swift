import AVFoundation
import MediaPlayer
import UIKit

/// Plays songs natively through AVAudioEngine with the same 8-band EQ, bass and treble shelves and
/// headroom as the web app, so playback keeps going with the screen locked and the EQ is always on.
/// Songs are downloaded first (the next song in the queue is fetched while the current one plays),
/// then played from the file. All methods are called on the main thread.
final class Player {
    static let shared = Player()

    /// Events for the web page: state updates, track changes, failures.
    var onEvent: (([String: Any]) -> Void)?

    // Made again when the phone's sound system starts over (rebuild).
    private(set) var engine = AVAudioEngine()
    private var node = AVAudioPlayerNode()
    private var input = AVAudioMixerNode()      // turns any file (mono, 22 kHz, surround…) into 44.1 kHz stereo for the EQ
    private var eq = AVAudioUnitEQ(numberOfBands: 10)
    private var limiter = Player.effect(kAudioUnitSubType_PeakLimiter)
    private var eqNow: [String: Any] = [:]      // the page's last EQ message
    private var format: AVAudioFormat?          // what the player node is connected with
    private var ready = false                   // the parts above are connected to each other

    private var file: AVAudioFile?
    private(set) var partial = false            // `file` is only the beginning; the rest is still downloading
    private(set) var loadError: Error?          // the rest couldn't be downloaded
    private var beginnings: [URL] = []          // temporary files of this song, removed when it's over
    private var seekBase: Double = 0            // where in the song the current segment starts
    private var lastTime: Double = 0            // last known position; survives engine restarts
    private var startAt: Double = 0             // position to begin at when the song is ready
    private var progress: Double = 0            // download progress of the current song
    private var fails = 0                       // songs in a row that couldn't be played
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
        setUpNodes()
        if let saved = UserDefaults.standard.dictionary(forKey: "eqp-eq") { setEQ(saved, save: false) }
        Songs.shared.onProgress = { [weak self] key, p in
            guard let self = self, self.loading, let t = self.current, Songs.key(t) == key else { return }
            self.progress = p
            self.onEvent?(self.state())
        }
        Songs.shared.onBeginning = { [weak self] key, url in
            guard let self = self, let t = self.current, Songs.key(t) == key, self.file == nil ? self.loading : self.partial else {
                try? FileManager.default.removeItem(at: url)
                return
            }
            self.beginnings.append(url)
            do { if self.file == nil { try self.startFile(url, whole: false) } else { try self.extend(url, whole: false) } }
            catch { NSLog("[player] beginning: %@", error.localizedDescription) }
        }
        setUpSessionObservers()
        setUpRemoteCommands()
    }

    // MARK: EQ

    private static func effect(_ type: OSType) -> AVAudioUnitEffect {
        AVAudioUnitEffect(audioComponentDescription: AudioComponentDescription(
            componentType: kAudioUnitType_Effect, componentSubType: type,
            componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0))
    }

    private func setUpNodes() {
        for n in [node, input, eq, limiter] as [AVAudioNode] { engine.attach(n) }
        for (i, f) in Player.freqs.enumerated() {
            let b = eq.bands[i]
            b.frequency = f
            b.filterType = i == 0 ? .lowShelf : i == 7 ? .highShelf : .parametric
            b.bandwidth = 1.17          // octaves; same shape as the web app's Q = 1.2
            b.gain = 0
            b.bypass = false
        }
        eq.bands[8].filterType = .lowShelf; eq.bands[8].frequency = 200; eq.bands[8].bypass = false     // bass knob
        eq.bands[9].filterType = .highShelf; eq.bands[9].frequency = 7000; eq.bands[9].bypass = false  // treble knob
    }

    /// The phone's sound system stopped and started again. It's rare, but everything made before is dead then, and the
    /// app would stay silent until it's closed. So make it all new and carry on from the same place.
    private func rebuild() {
        let t = lastTime, on = playing
        playing = false
        segGen += 1
        interrupted = false
        engine = AVAudioEngine(); node = AVAudioPlayerNode(); input = AVAudioMixerNode(); eq = AVAudioUnitEQ(numberOfBands: 10)
        limiter = Player.effect(kAudioUnitSubType_PeakLimiter)
        ready = false
        format = nil
        setUpNodes()
        setEQ(eqNow, save: false)
        guard let u = file?.url, let f = try? AVAudioFile(forReading: u) else { return }
        file = f
        connect(f.processingFormat)
        if on { goOrWait(from: t) }
        changed()
    }

    func setEQ(_ v: [String: Any], save: Bool = true) {
        let g = (v["g"] as? [Any])?.map { ($0 as? NSNumber)?.floatValue ?? 0 } ?? []
        for i in 0..<8 { eq.bands[i].gain = i < g.count ? clamp(g[i], -24, 24) : 0 }
        eq.bands[8].gain = clamp((v["bass"] as? NSNumber)?.floatValue ?? 0, -24, 24)
        eq.bands[9].gain = clamp((v["treble"] as? NSNumber)?.floatValue ?? 0, -24, 24)
        eq.globalGain = clamp((v["pre"] as? NSNumber)?.floatValue ?? 0, -40, 24)
        eqNow = ["g": g.map { Double($0) }, "bass": Double(eq.bands[8].gain), "treble": Double(eq.bands[9].gain),
                 "pre": Double(eq.globalGain)]
        if save { UserDefaults.standard.set(eqNow, forKey: "eqp-eq") }
    }
    private func clamp(_ x: Float, _ a: Float, _ b: Float) -> Float { max(a, min(b, x.isFinite ? x : 0)) }

    // MARK: Engine

    /// Connects everything after the player node. This wakes up the phone's sound system, so it waits until
    /// a song is about to play: opening the app never depends on it.
    private func setUpGraph() {
        guard !ready else { return }
        ready = true
        let stereo = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!
        if Player.silent { playIntoNothing(stereo) }
        engine.connect(input, to: eq, format: stereo)
        engine.connect(eq, to: limiter, format: stereo)
        engine.connect(limiter, to: engine.mainMixerNode, format: stereo)
    }

    private func connect(_ fmt: AVAudioFormat) {
        setUpGraph()
        if let f = format, f == fmt { return }
        if engine.isRunning { engine.stop() }
        engine.disconnectNodeOutput(node)
        engine.connect(node, to: input, format: fmt)
        format = fmt
        engine.prepare()
    }

    private func startEngine() throws {
        if !Player.silent {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
            try AVAudioSession.sharedInstance().setActive(true)
        }
        interrupted = false             // the phone gave us the sound, so nobody else has it
        if !engine.isRunning { try engine.start() }
    }

    private func stopNode() { if ready { node.stop() } }

    #if DEBUG && targetEnvironment(simulator)
    /// Some build machines have no working sound, and there a simulated iPhone can't play. ios/test.sh then
    /// leaves this file, and the player runs at normal speed into nothing. Never part of the real app.
    static let silent = FileManager.default.fileExists(atPath: "/tmp/eqp-silent")
    private var pump: Timer?
    private var pumpedAt = 0.0
    private var owed = 0.0                      // frames that should have played by now

    private func playIntoNothing(_ fmt: AVAudioFormat) {
        do { try engine.enableManualRenderingMode(.offline, format: fmt, maximumFrameCount: 4096) }
        catch { NSLog("[player] silent mode: %@", error.localizedDescription); return }
        guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 4096) else { return }
        pumpedAt = ProcessInfo.processInfo.systemUptime
        let t = Timer(timeInterval: 0.02, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            let now = ProcessInfo.processInfo.systemUptime, passed = now - self.pumpedAt
            self.pumpedAt = now
            guard self.engine.isRunning else { self.owed = 0; return }
            self.owed = min(self.owed + passed * fmt.sampleRate, fmt.sampleRate)
            while self.owed >= 1024 {
                self.owed -= 1024
                do { _ = try self.engine.renderOffline(1024, to: buf) } catch { NSLog("[player] silent mode: %@", error.localizedDescription) }
            }
        }
        RunLoop.main.add(t, forMode: .common)
        pump = t
    }
    #else
    static let silent = false
    private func playIntoNothing(_ fmt: AVAudioFormat) {}
    #endif

    private var duration: Double {
        guard let f = file, !partial else { return max(usable, (current?["dur"] as? NSNumber)?.doubleValue ?? 0) }
        return Double(f.length) / f.processingFormat.sampleRate
    }

    private var currentTime: Double {
        guard file != nil else { return 0 }
        if playing, engine.isRunning, let nt = node.lastRenderTime, nt.isSampleTimeValid,
           let pt = node.playerTime(forNodeTime: nt), pt.sampleRate > 0 {
            lastTime = min(duration, seekBase + max(0, Double(pt.sampleTime) / pt.sampleRate))
        }
        return lastTime
    }

    private var current: [String: Any]? { index >= 0 && index < queue.count ? queue[index] : nil }

    /// How much of the file can be played. The very end of a beginning isn't clean yet, so it's left out.
    private var usableFrames: AVAudioFramePosition {
        guard let f = file else { return 0 }
        return max(0, f.length - (partial ? 4096 : 0))
    }
    /// The same in seconds.
    var usable: Double { file.map { Double(usableFrames) / $0.processingFormat.sampleRate } ?? 0 }

    private func schedule(from t: Double) {
        guard let f = file else { return }
        let sr = f.processingFormat.sampleRate
        let start = AVAudioFramePosition(max(0, min(t, usable - 0.25)) * sr)
        node.stop()
        seekBase = Double(start) / sr
        lastTime = seekBase
        append(from: start)
    }

    /// Queues the file from a frame on, after whatever is already playing.
    private func append(from start: AVAudioFramePosition) {
        guard let f = file else { return }
        segGen += 1
        let my = segGen
        let count = AVAudioFrameCount(max(0, usableFrames - start))
        guard count > 0 else { return }
        node.scheduleSegment(f, startingFrame: start, frameCount: count, at: nil,
                             completionCallbackType: Player.silent ? .dataRendered : .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async { self?.segmentFinished(my) }
        }
    }

    /// Starts (or restarts) the current file at a position.
    private func run(from t: Double) throws {
        try startEngine()
        schedule(from: t)
        playing = true
        // Headphones that come or go stop the engine at any moment, and asking a stopped one to play ends the app. The
        // message about that change is on its way then, and starts it again (setUpSessionObservers).
        if engine.isRunning { node.play() }
    }

    /// Plays from a position, or waits there if that part of the song hasn't arrived yet.
    private func go(from t: Double) throws {
        if partial, t > usable - 0.5 {
            halt()
            if let e = loadError { failed(index, e); return }
            seekBase = t; lastTime = t
            loading = true
            return
        }
        loading = false
        try run(from: t)
    }

    /// The same, but when the phone won't give the sound now (a call is on, or another app took over while this song was
    /// loading), the song waits there, paused, for Play or for the end of the call.
    private func goOrWait(from t: Double) {
        if !interrupted {
            do { try go(from: t); return } catch { NSLog("[player] no sound now: %@", error.localizedDescription) }
        }
        halt()
        loading = false
        seekBase = t; lastTime = t
        resumeAfterInterruption = interrupted
    }

    /// Stops the sound but remembers the position.
    private func halt() {
        let t = currentTime
        playing = false
        segGen += 1
        stopNode()           // stop + reschedule on resume keeps the position exact
        seekBase = t
        lastTime = t
    }

    private func segmentFinished(_ my: Int) {
        // An engine that was stopped (headphones, a call) also calls its songs finished. Those carry on from where they were.
        guard my == segGen, playing, engine.isRunning else { return }
        if partial {
            // Played faster than it downloads: wait for the rest.
            goOrWait(from: usable)
            changed()
            return
        }
        if repeatMode == "one" {
            goOrWait(from: 0)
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

    func play(queue q: [[String: Any]], index i: Int, at t: Double = 0, radio r: Bool = false) {
        queue = q
        radio = r
        listGen += 1
        extending = false
        whenExtended = []
        fails = 0
        interrupted = false
        start(at: i, from: t)
    }

    /// Reorders the upcoming songs (shuffle on/off) without interrupting the one playing.
    func setQueue(_ q: [[String: Any]], index i: Int) {
        guard i >= 0, i < q.count else { return }
        // The page can be a song behind when it just woke up: stay with the song that is on.
        let on = current.map { Songs.key($0) }
        queue = q
        // The same song can be in there twice: the one nearest to where the page is.
        index = Songs.key(q[i]) == on ? i : q.indices.filter { Songs.key(q[$0]) == on }.min { abs($0 - i) < abs($1 - i) } ?? i
        prefetchNext()
        changed()
    }

    func setRepeat(_ m: String) { repeatMode = ["all", "one"].contains(m) ? m : "off" }

    func pause() {
        resumeAfterInterruption = false
        guard file != nil else {
            // Still downloading: stay on this song but don't start it.
            if loading { gen += 1; loading = false; changed() }
            return
        }
        loading = false
        halt()
        engine.pause()
        changed()
    }

    func resume() {
        interrupted = false
        guard file != nil else {
            if current != nil, !loading { start(at: index, from: startAt) }
            return
        }
        guard !loading, !playing || !engine.isRunning else { return }
        goOrWait(from: lastTime)
        changed()
    }

    func toggle() { playing || loading ? pause() : resume() }

    func seek(_ t: Double) {
        guard file != nil else { startAt = max(0, t); return }
        if playing || loading { goOrWait(from: max(0, min(t, duration - 0.25))) }
        else { halt(); lastTime = max(0, min(t, duration - 0.25)); seekBase = lastTime }
        changed()
    }

    func next() { interrupted = false; start(at: nextIndex) }
    func prev() { interrupted = false; if currentTime > 3 { seek(0) } else { start(at: max(0, index - 1)) } }

    func stop() {
        gen += 1
        segGen += 1
        playing = false
        stopNode()
        loading = false
        file = nil
        forgetBeginnings()
        startAt = 0
        if engine.isRunning { engine.pause() }
        timer?.invalidate(); timer = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func start(at i: Int, from t0: Double = 0) {
        guard i >= 0, i < queue.count else {
            let end = { self.stop(); self.onEvent?(["type": "ended"]) }
            guard radio, i > 0 else { end(); return }
            // Similar songs were asked for, so find more before giving up.
            halt()
            gen += 1
            loading = true
            let my = gen
            changed()
            extendRadio { found in
                guard my == self.gen, self.loading else { return }
                if found { self.start(at: i) } else { end() }
            }
            return
        }
        index = i
        let t = queue[i]
        gen += 1
        let my = gen
        segGen += 1
        playing = false
        stopNode()
        file = nil
        forgetBeginnings()
        loading = true
        progress = 0
        startAt = t0
        seekBase = 0; lastTime = 0
        changed()
        loadArtwork(t)
        // With the screen locked the page sleeps and can't add similar songs, so that happens here.
        if radio, i > 0, i >= queue.count - 3, UIApplication.shared.applicationState != .active { extendRadio() }

        // A song that's on the phone starts right away.
        if let url = Songs.shared.find(Songs.key(t)) {
            do { try startFile(url); return } catch {
                NSLog("[player] can't open the saved file: %@", error.localizedDescription)
                if !Songs.imported(Songs.key(t)) { Songs.shared.delete(Songs.key(t)) }   // damaged: download it again
                else { failed(i, error); return }
            }
        }
        Songs.shared.wanted = Songs.key(t)
        // Keep the app awake while the song downloads, even if the screen is locked.
        let bg = BackgroundTask("load song")
        Task.detached(priority: .userInitiated) {
            do {
                let url = try await Songs.shared.fetch(t)
                DispatchQueue.main.async {
                    if my == self.gen {
                        do { if self.file == nil { try self.startFile(url) } else { try self.extend(url, whole: true) } }
                        catch { self.failed(i, error) }
                    }
                    bg.end()
                }
            } catch {
                DispatchQueue.main.async {
                    if my == self.gen {
                        // What is already here can still be played to its end.
                        if self.partial, !self.loading { self.loadError = error } else { self.failed(i, error) }
                    }
                    bg.end()
                }
            }
        }
    }

    /// Only throws when the file itself can't be read.
    private func startFile(_ url: URL, whole: Bool = true) throws {
        let f = try AVAudioFile(forReading: url)
        file = f
        partial = !whole
        connect(f.processingFormat)
        goOrWait(from: startAt)
        startAt = 0
        fails = 0
        changed()
        if whole { prefetchNext() }
    }

    /// More of the current song has arrived (or all of it). It's the same song from the start, so the
    /// new part is queued right behind the part that is playing, without a gap.
    private func extend(_ url: URL, whole: Bool) throws {
        let f = try AVAudioFile(forReading: url)
        guard let old = file, partial, whole || f.length > old.length else { return }
        let end = usableFrames, t = currentTime
        file = f
        partial = !whole
        if whole { loadError = nil }
        if loading {
            connect(f.processingFormat)
            goOrWait(from: lastTime)
        } else if playing {
            if f.processingFormat == old.processingFormat, usableFrames > end { append(from: end) }
            else { connect(f.processingFormat); goOrWait(from: t) }
        } else { connect(f.processingFormat) }
        changed()
        if whole { prefetchNext() }
    }

    private func forgetBeginnings() {
        partial = false
        loadError = nil
        Songs.shared.wanted = ""
        for u in beginnings { try? FileManager.default.removeItem(at: u) }
        beginnings = []
    }

    // MARK: Similar songs

    private var radio = false                   // keep adding songs like the last one
    private var listGen = 0                     // bumps with every new list, so late answers are ignored
    private var extending = false
    private var whenExtended: [(Bool) -> Void] = []
    private var queueNews = false               // songs were added while the page was asleep

    private func extendRadio(then done: ((Bool) -> Void)? = nil) {
        guard radio, let seed = queue.last, seed["yt"] != nil || seed["sc"] != nil else { done?(false); return }
        if let d = done { whenExtended.append(d) }
        guard !extending else { return }
        extending = true
        let my = listGen, bg = BackgroundTask("similar songs")
        Task.detached(priority: .userInitiated) {
            let found = ((try? await Resolver.shared.call("radio", seed)) as? [[String: Any]]) ?? []
            DispatchQueue.main.async {
                bg.end()
                guard my == self.listGen else { return }
                self.extending = false
                let have = Set(self.queue.map { Songs.key($0) })
                let more = found.filter { !have.contains(Songs.key($0)) }
                if !more.isEmpty {
                    self.queue += more
                    self.queueNews = true
                    if UIApplication.shared.applicationState == .active { self.sendQueue() }
                    if self.file != nil, !self.partial, !self.loading { self.prefetchNext() }
                }
                let waiting = self.whenExtended
                self.whenExtended = []
                waiting.forEach { $0(!more.isEmpty) }
            }
        }
    }

    private func sendQueue() {
        guard queueNews else { return }
        queueNews = false
        onEvent?(["type": "queue", "queue": queue])
    }

    /// The file being played, so clearing the cache leaves it alone.
    var playingFile: URL? { file?.url }

    private func prefetchNext() {
        let j = nextIndex
        guard repeatMode != "one", j != index, j < queue.count else { return }
        let t = queue[j]
        if Songs.imported(Songs.key(t)) { return }
        Task.detached(priority: .utility) { _ = try? await Songs.shared.fetch(t) }
    }

    private func failed(_ i: Int, _ error: Error) {
        loading = false
        playing = false
        if file != nil {            // broke off partway: trying again starts from here
            startAt = lastTime
            segGen += 1
            node.stop()
            file = nil
            forgetBeginnings()
        }
        fails += 1
        NSLog("[player] failed: %@", error.localizedDescription)
        let active = UIApplication.shared.applicationState == .active
        onEvent?(["type": "failed", "i": i, "key": current?["key"] ?? "", "msg": error.localizedDescription,
                  "offline": !Net.shared.online, "handled": !active])
        // With the app in the background the page can't decide, so move on by ourselves.
        if !active, fails < 5 {
            let my = gen, n = nextIndex, bg = BackgroundTask("next song")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                if my == self.gen { self.start(at: n) }
                bg.end()
            }
        } else { changed() }
    }

    // MARK: State for the page and the lock screen

    func state() -> [String: Any] {
        ["type": "state", "i": index, "key": current?["key"] ?? "", "playing": playing, "loading": loading,
         "time": file == nil ? startAt : currentTime, "dur": duration, "p": progress]
    }

    /// Everything the page needs to pick up where the player is, for when iOS had to reload the page.
    func session() -> [String: Any]? {
        guard file != nil || loading else { return nil }
        var s = state()
        s["queue"] = queue
        return s
    }

    /// Sent when the app comes back to the front, because the page slept in the meantime.
    func resync() {
        guard file != nil || loading else { return }
        sendQueue()
        onEvent?(state())
    }

    private func changed() {
        onEvent?(state())
        updateNowPlaying()
        if playing, timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self = self else { return }
                _ = self.currentTime         // keeps lastTime fresh, also with the screen locked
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
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0
        ]
        if let a = artwork, a.url == artKey(t) {
            let img = a.image
            info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func artKey(_ t: [String: Any]) -> String {
        for k in ["artBig", "art"] { if let s = t[k] as? String, !s.isEmpty { return s } }
        return Songs.key(t)
    }

    private func loadArtwork(_ t: [String: Any]) {
        let s = artKey(t)
        guard !s.isEmpty, artwork?.url != s else { return }
        if let d = Songs.shared.artwork(Songs.key(t)), let img = UIImage(data: d) { artwork = (s, img); updateNowPlaying() }
        guard let url = URL(string: s), url.scheme == "https" else { return }
        URLSession.shared.dataTask(with: url) { data, _, _ in
            guard let data = data, let img = UIImage(data: data) else { return }
            DispatchQueue.main.async {
                guard let c = self.current, self.artKey(c) == s else { return }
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
                // A call or another app took over. A song that's still loading waits as well (goOrWait).
                self.interrupted = true
                if self.playing { self.halt(); self.changed(); self.resumeAfterInterruption = true }
            } else {
                let opts = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                let again = opts.contains(.shouldResume) && self.resumeAfterInterruption
                self.interrupted = false
                self.resumeAfterInterruption = false
                guard again else { return }
                self.resume()
                guard !self.playing, !self.loading else { return }
                // Right after a call the phone sometimes still says no: once more, unless something else happens first.
                self.resumeAfterInterruption = true
                let my = self.gen
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    guard my == self.gen, self.resumeAfterInterruption, !self.interrupted, !self.playing else { return }
                    self.resumeAfterInterruption = false
                    self.resume()
                }
            }
        }
        nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] n in
            guard let raw = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
            self?.pause()   // headphones unplugged
        }
        // Headphones or a speaker connected or disconnected: the engine stops itself. Carry on from the
        // same place, after a moment so that unplugging headphones pauses instead of playing out loud.
        nc.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { [weak self] n in
            guard let self = self, n.object as? AVAudioEngine === self.engine, self.file != nil, self.playing else { return }
            let t = self.lastTime, my = self.gen
            self.segGen += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                guard my == self.gen, self.playing, self.file != nil else { return }
                self.goOrWait(from: t)
                self.changed()
            }
        }
        nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in self?.rebuild() }
        nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.resync() }
    }
    private var interrupted = false             // a call or another app has the sound
    private var resumeAfterInterruption = false
}
