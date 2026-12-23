import AVFoundation
import WebKit
import XCTest
@testable import EQPlayer

/// Runs inside the app on an iPhone simulator: real playback, the EQ, and songs saved to the phone.
@MainActor
final class EQPlayerTests: XCTestCase {
    private var events: [[String: Any]] = []

    override func setUp() async throws {
        continueAfterFailure = false
        events = []
        // Take the page away, so that only the test talks to the player.
        if let root = (UIApplication.shared.delegate as? AppDelegate)?.window?.rootViewController, let web = root.view as? WKWebView {
            web.stopLoading()
            web.configuration.userContentController.removeAllScriptMessageHandlers()
            web.loadHTMLString("", baseURL: nil)
            try await Task.sleep(nanoseconds: 1_000_000_000)
        }
        Player.shared.onEvent = { [weak self] e in self?.events.append(e) }
        Keeper.shared.onEvent = { [weak self] e in self?.events.append(e) }
        Player.shared.setRepeat("off")
        Player.shared.setEQ(["g": [0, 0, 0, 0, 0, 0, 0, 0], "bass": 0, "treble": 0, "pre": 0], save: false)
    }

    override func tearDown() async throws { Player.shared.stop() }

    // MARK: Helpers

    private func note(_ s: String) {
        print("[note] \(s)")
        let dir = URL(fileURLWithPath: "/tmp/eqp-shots"), f = dir.appendingPathComponent("notes.txt")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let old = (try? String(contentsOf: f, encoding: .utf8)) ?? ""
        try? (old + s + "\n").write(to: f, atomically: true, encoding: .utf8)
    }

    private func until(_ secs: Double, _ what: String, file: StaticString = #filePath, line: UInt = #line, _ ok: () -> Bool) async throws {
        let end = Date().addingTimeInterval(secs)
        while !ok() {
            if Date() > end { XCTFail("Timed out: \(what). State: \(Player.shared.state())", file: file, line: line); throw CancellationError() }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    /// Why the song that was asked for can't be downloaded, if it can't.
    private var refusal: String? {
        events.first { $0["type"] as? String == "failed" }?["msg"] as? String ?? Player.shared.loadError?.localizedDescription
    }

    /// The same as `until`, for songs from the internet: ends at once when the song is refused.
    private func untilSong(_ secs: Double, _ what: String, file: StaticString = #filePath, line: UInt = #line, _ ok: () -> Bool) async throws {
        try await until(secs, what, file: file, line: line) { ok() || self.refusal != nil }
        if let m = refusal { throw ResolverError(message: m) }
    }

    private var time: Double { Player.shared.state()["time"] as? Double ?? -1 }
    private var key: String { Player.shared.state()["key"] as? String ?? "" }

    private func sine(_ hz: Double, secs: Double, rate: Double, channels: AVAudioChannelCount) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("Tone Maker - \(Int(hz)) Hz \(UUID().uuidString.prefix(4)).wav")
        let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: channels, interleaved: false)!
        let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(secs * rate))!
        buf.frameLength = buf.frameCapacity
        for c in 0..<Int(channels) { for i in 0..<Int(buf.frameLength) { buf.floatChannelData![c][i] = Float(0.1 * sin(Double(i) / rate * 2 * .pi * hz)) } }
        let f = try AVAudioFile(forWriting: url, settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: channels, AVLinearPCMBitDepthKey: 16])
        try f.write(from: buf)
        return url
    }

    private func search(_ src: String, _ q: String) async throws -> [[String: Any]] {
        try await (Resolver.shared.call("search", ["src": src, "q": q]) as? [[String: Any]]) ?? []
    }

    private func short(_ l: [[String: Any]]) -> [String: Any]? {
        l.first { let d = ($0["dur"] as? NSNumber)?.doubleValue ?? 0; return d > 60 && d < 330 }
    }

    // MARK: Playback

    /// Imported files of different kinds play, seek, pause where they were, and move on by themselves.
    func testPlaysQueue() async throws {
        // Without a real sound output, the engine's clock only fits files at its own rate.
        let odd = !Player.silent
        if !odd { note("files of other kinds (22 kHz mono, 48 kHz): not checked without real sound") }
        let a = try await Songs.shared.importFile(sine(220, secs: 8, rate: odd ? 22050 : 44100, channels: odd ? 1 : 2))
        let b = try await Songs.shared.importFile(sine(330, secs: 2, rate: odd ? 48000 : 44100, channels: 2))
        XCTAssertEqual(a["artist"] as? String, "Tone Maker")
        XCTAssertEqual(a["dur"] as? Double ?? 0, 8, accuracy: 0.1)
        let p = Player.shared, ka = a["key"] as! String, kb = b["key"] as! String
        p.play(queue: [a, b], index: 0)
        XCTAssertTrue(p.playing, "a file on the phone starts right away")
        try await until(5, "time moves") { self.time > 0.8 }
        p.pause()
        let t = time
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(time, t, accuracy: 0.01, "pause keeps the position")
        p.resume()
        try await until(4, "resumes") { self.time > t + 0.3 }
        XCTAssertLessThan(time, t + 2)
        p.seek(6.5)
        XCTAssertGreaterThan(time, 6.3)
        try await until(6, "goes on to the second song") { self.key == kb && p.playing }
        try await until(6, "stops at the end") { self.events.contains { $0["type"] as? String == "ended" } }
        // Repeat one song, and start partway in.
        p.setRepeat("one")
        p.play(queue: [a, b], index: 1, at: 1.4)
        XCTAssertGreaterThan(time, 1.3)
        try await until(5, "starts the same song again") { self.key == kb && self.time > 0.1 && self.time < 1 }
        for k in [ka, kb] { Songs.shared.delete(k); XCTAssertNil(Songs.shared.find(k)) }
    }

    /// Measures the sound coming out: +12 dB at 65 Hz has to make a 60 Hz tone much louder.
    func testEQChangesTheSound() async throws {
        let a = try await Songs.shared.importFile(sine(60, secs: 12, rate: 44100, channels: 2))
        let p = Player.shared
        p.play(queue: [a], index: 0)
        let mix = p.engine.mainMixerNode
        let box = Level()
        box.listen(to: mix)
        defer { mix.removeTap(onBus: 0) }
        try await until(5, "sound comes out") { box.get() > 0.01 }
        try await Task.sleep(nanoseconds: 800_000_000)
        let flat = box.get()
        p.setEQ(["g": [12, 0, 0, 0, 0, 0, 0, 0], "bass": 0, "treble": 0, "pre": 0], save: false)
        try await Task.sleep(nanoseconds: 1_200_000_000)
        let boosted = box.get(), db = 20 * log10(boosted / flat)
        note(String(format: "EQ: +12 dB at 65 Hz makes a 60 Hz tone %.1f dB louder", db))
        XCTAssertGreaterThan(db, 6)
        Songs.shared.delete(a["key"] as! String)
    }

    // MARK: Real songs

    /// Finds a song, plays it, saves it like the heart does, and checks it stays when the cache is cleared.
    private func fullTrip(_ src: String, _ q: String) async throws {
        let found = try await search(src, q)
        guard let t = short(found) else { return XCTFail("\(src): no songs found") }
        let k = Songs.key(t), p = Player.shared
        Songs.shared.delete(k)
        let t0 = Date()
        p.play(queue: [t], index: 0)
        try await untilSong(60, "\(src) song loads") { p.playing }
        let secs = Date().timeIntervalSince(t0)
        try await untilSong(8, "\(src) song plays") { self.time > 2 }
        try await untilSong(90, "\(src) song is complete") { !p.partial }
        let real = p.state()["dur"] as? Double ?? 0, listed = (t["dur"] as? NSNumber)?.doubleValue ?? 0
        XCTAssertEqual(real, listed, accuracy: 5, "the whole song arrived")
        note(String(format: "%@: played “%@”, %.0f s long, started after %.1f s", src, t["title"] as? String ?? "", real, secs))

        p.stop()
        let r = Keeper.shared.keep([t], retry: true)
        XCTAssertEqual(r["saved"] as? [String], [k], "a song that was just played is saved at once")
        Songs.shared.clearCache(except: nil)
        XCTAssertTrue(Songs.shared.isSaved(k))
        XCTAssertNotNil(Songs.shared.find(k))
        _ = Keeper.shared.keep([], retry: false)
        XCTAssertFalse(Songs.shared.isSaved(k), "a song that left the library isn't kept")
        Songs.shared.delete(k)
    }

    func testSoundCloudSong() async throws { try await fullTrip("sc", "lofi beats") }

    /// YouTube often refuses data-centre computers, so a refusal is reported instead of failing the build.
    func testYouTubeSong() async throws {
        do { try await fullTrip("yt", "rick astley never gonna give you up") } catch let e as ResolverError {
            note("yt: refused on this machine: \(e.message)")
            throw XCTSkip("YouTube refused this machine: \(e.message)")
        }
    }

    /// A mix of an hour or more has to start long before it is completely downloaded, run on without a
    /// stop where the first part ends, and be complete afterwards.
    private func longMix(_ src: String, _ q: String) async throws {
        let found = try await search(src, q)
        guard let t = found.first(where: { let d = ($0["dur"] as? NSNumber)?.doubleValue ?? 0; return d > 3000 && d < 9000 }) else {
            note("\(src): no long mix found")
            throw XCTSkip("no long mix found")
        }
        let k = Songs.key(t), p = Player.shared, listed = (t["dur"] as? NSNumber)?.doubleValue ?? 0
        Songs.shared.delete(k)
        let t0 = Date()
        p.play(queue: [t], index: 0)
        try await untilSong(120, "\(src) mix starts") { p.playing }
        let first = Date().timeIntervalSince(t0), early = p.partial, edge = p.usable
        note(String(format: "%@ mix of %.0f min: started after %.1f s, %@", src, listed / 60, first, early ? String(format: "with the first %.0f s downloaded", edge) : "completely downloaded"))
        if early {
            XCTAssertEqual(p.state()["dur"] as? Double ?? 0, listed, accuracy: 10, "shows the full length from the start")
            p.seek(max(0, edge - 3))
            try await untilSong(60, "\(src) mix runs past its first part") { p.playing && self.time > edge + 2 }
        }
        try await untilSong(240, "\(src) mix is complete") { !p.partial && p.playing }
        note(String(format: "%@ mix: complete after %.0f s", src, Date().timeIntervalSince(t0)))
        XCTAssertEqual(p.state()["dur"] as? Double ?? 0, listed, accuracy: 10)
        p.seek(2500)
        try await until(8, "\(src) mix plays from the middle") { self.time > 2501 }
        p.stop()
        Songs.shared.delete(k)
    }

    /// With "similar songs" on, the end of the list isn't the end of the music.
    func testSimilarSongsKeepComing() async throws {
        let found = try await search("sc", "lofi beats")
        guard let t = short(found) else { throw XCTSkip("no song found") }
        let p = Player.shared, first = Songs.key(t)
        p.play(queue: [t], index: 0, radio: true)
        try await until(60, "the first song plays") { p.playing }
        p.next()
        try await until(90, "a similar song plays") { p.playing && self.key != first }
        XCTAssertEqual(p.state()["i"] as? Int, 1)
        let added = events.first { $0["type"] as? String == "queue" }?["queue"] as? [[String: Any]]
        XCTAssertGreaterThan(added?.count ?? 0, 5, "the page hears about the new songs")
        note("similar songs added by the player: \((added?.count ?? 1) - 1)")
    }

    func testLongSoundCloudMix() async throws { try await longMix("sc", "lofi beats mix") }

    func testLongYouTubeMix() async throws {
        do { try await longMix("yt", "lofi hip hop mix 1 hour") } catch let e as ResolverError {
            note("yt mix: refused on this machine: \(e.message)")
            throw XCTSkip("YouTube refused this machine: \(e.message)")
        }
    }

    /// Reads shared playlist links, and finds a Spotify song on YouTube.
    func testImportsPlaylists() async throws {
        do { _ = try await Resolver.shared.call("search", ["src": "link", "q": "hello"]); XCTFail("that is no link") }
        catch { XCTAssertTrue(error.localizedDescription.contains("IMPORT "), "the page gets the message: \(error.localizedDescription)") }
        var lists: [[String: Any]] = []
        for link in ["https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x", "https://soundcloud.com/dzcnczlv19sy/sets/lofi-hip-hop"] {
            do {
                let r = try await Resolver.shared.call("search", ["src": "link", "q": link]) as? [String: Any]
                lists.append(try XCTUnwrap(r))
            } catch { note("import: \(error.localizedDescription)"); throw XCTSkip("the playlist isn't available to this machine") }
        }
        let spotify = lists[0]["items"] as? [[String: Any]] ?? [], sc = lists[1]["items"] as? [[String: Any]] ?? []
        note("import: \(spotify.count) songs from Spotify, \(sc.count) from SoundCloud")
        XCTAssertGreaterThan(spotify.count, 10)
        XCTAssertGreaterThan(sc.count, 10)
        XCTAssertNotNil(sc.first?["t"], "SoundCloud songs are ready to play")
        var q = try XCTUnwrap(spotify.first); q["src"] = "match"; q["q"] = q["title"]
        do {
            let hit = (try await Resolver.shared.call("search", q) as? [[String: Any]])?.first
            XCTAssertNotNil(hit?["yt"], "found on YouTube")
        } catch { note("import: YouTube search: \(error.localizedDescription)") }
    }

    /// Artists, albums and playlists are found and open with their songs, and a song from there has sound.
    func testArtistsAndPlaylists() async throws {
        func ask(_ a: [String: Any]) async throws -> Any { try await Resolver.shared.call("search", a) }
        func text(_ d: [String: Any]?, _ k: String) -> String { d?[k] as? String ?? "" }
        var opened = 0
        for (at, q) in [("sc", "yeat"), ("yt", "daft punk")] {
            do {
                let cards = try await ask(["src": "find", "at": at, "q": q]) as? [[String: Any]] ?? []
                note("\(at): \(cards.count) for “\(q)”: \(Set(cards.map { text($0, "kind") }).sorted().joined(separator: ", "))")
                guard let artist = cards.first(where: { text($0, "kind") == "artist" }), let set = cards.first(where: { text($0, "kind") == "playlist" }) else {
                    if at == "sc" { XCTFail("sc: no artist or no playlist") }        // YouTube Music isn't in every country
                    continue
                }
                let page = try await ask(["src": "artist", "id": text(artist, "id")]) as? [String: Any] ?? [:]
                let songs = page["songs"] as? [[String: Any]] ?? [], rows = page["rows"] as? [[String: Any]] ?? []
                note("\(at): \(text(page, "name")), \(text(page, "info")): \(songs.count) songs, \(rows.map { text($0, "title") }.joined(separator: ", "))")
                XCTAssertGreaterThan(songs.count, 2, "\(at): the artist's songs")
                XCTAssertTrue(text(page, "art").hasPrefix("https://"), "\(at): the artist's picture")
                let list = try await ask(["src": "list", "id": text(set, "id")]) as? [String: Any] ?? [:], items = list["songs"] as? [[String: Any]] ?? []
                note("\(at): “\(text(list, "name"))” by \(text(list, "by")): \(items.count) songs")
                XCTAssertGreaterThan(items.count, 0, "\(at): the playlist's songs")
                opened += 1
                let audio = try await Resolver.shared.call("resolve", try XCTUnwrap(songs.first)) as? [String: Any]
                XCTAssertFalse((audio?["parts"] as? [Any] ?? []).isEmpty, "\(at): the first song has sound")
            } catch let e as ResolverError { note("\(at): artists and playlists refused on this machine: \(e.message)") }
        }
        if opened == 0 { throw XCTSkip("neither YouTube nor SoundCloud answered this machine") }
    }

    /// When YouTube won't hand out a song's sound, the same song comes from SoundCloud, or none at all: never somebody's edit.
    func testBackupOnSoundCloud() async throws {
        let song: [String: Any] = ["yt": "FGBhQbmPwH8", "title": "One More Time", "artist": "Daft Punk", "dur": 322, "away": true]
        let r = try await Resolver.shared.call("resolve", song) as? [String: Any], via = r?["via"] as? String ?? "", dur = (r?["dur"] as? NSNumber)?.doubleValue ?? 0
        note("backup: “One More Time” via \(via), \(Int(dur)) s")
        XCTAssertTrue(via.hasPrefix("sc-"), "from SoundCloud")
        XCTAssertEqual(dur, 322, accuracy: 4, "the whole song, at its own speed")
    }

    /// Hearting a song that was never played downloads it in the background.
    func testKeeperDownloads() async throws {
        let found = try await search("sc", "chill beats")
        guard let t = short(found) else { return XCTFail("no songs found") }
        let k = Songs.key(t)
        Songs.shared.delete(k)
        let r = Keeper.shared.keep([t], retry: true)
        XCTAssertEqual(r["saved"] as? [String], [])
        try await until(60, "song is saved") { self.events.contains { $0["type"] as? String == "save" && $0["state"] as? String == "saved" && $0["key"] as? String == k } }
        XCTAssertTrue(Songs.shared.isSaved(k))
        XCTAssertNotNil(Songs.shared.artwork(k), "its cover is saved too")
        let b = Songs.shared.bytes()
        note("saved for offline: \(b.saved / 1000) kB, cover included")
        _ = Keeper.shared.keep([], retry: false)
        Songs.shared.delete(k)
    }

    func testSimilarSongs() async throws {
        let found = try await search("yt", "daft punk one more time")
        let r = try await Resolver.shared.call("radio", ["yt": found.first?["yt"] ?? ""] as [String: Any]) as? [[String: Any]] ?? []
        note("yt: \(found.count) search results, \(r.count) similar songs")
        XCTAssertGreaterThan(r.count, 5)
    }

    func testStore() {
        XCTAssertTrue(Store.shared.set("eqp-test", "{\"a\":\"é\"}"))
        XCTAssertEqual(Store.shared.all()["eqp-test"], "{\"a\":\"é\"}")
        XCTAssertFalse(Store.shared.set("../evil", "x"))
        _ = Store.shared.set("eqp-test", "")
    }
}

/// Whether a simulated iPhone can play sound on this Mac at all. ios/test.sh runs this first, by itself.
final class SoundCheck: XCTestCase {
    func testSoundOutput() throws {
        try XCTSkipIf(Player.silent, "no working sound on this Mac")
        let engine = AVAudioEngine(), node = AVAudioPlayerNode()
        let fmt = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!
        let quiet = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 88200)!
        quiet.frameLength = 88200
        try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
        try AVAudioSession.sharedInstance().setActive(true)
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: fmt)
        try engine.start()
        let done = expectation(description: "a sound plays to its end")
        node.scheduleBuffer(quiet, at: nil, options: [], completionCallbackType: .dataPlayedBack) { _ in done.fulfill() }
        node.play()
        wait(for: [done], timeout: 15)
        engine.stop()
    }
}

/// The last measured loudness, written from the audio thread.
private final class Level: @unchecked Sendable {
    private let lock = NSLock()
    private var v: Float = 0
    func listen(to node: AVAudioNode) {
        node.installTap(onBus: 0, bufferSize: 4096, format: nil) { b, _ in
            guard let d = b.floatChannelData?[0] else { return }
            var s: Float = 0
            for i in 0..<Int(b.frameLength) { s += d[i] * d[i] }
            self.set((s / Float(max(1, b.frameLength))).squareRoot())
        }
    }
    func set(_ x: Float) { lock.lock(); v = x; lock.unlock() }
    func get() -> Float { lock.lock(); defer { lock.unlock() }; return v }
}
