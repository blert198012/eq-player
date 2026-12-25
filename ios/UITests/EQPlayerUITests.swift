import XCTest

/// Uses the app like a person would, on an iPhone simulator, and takes a picture of each screen.
final class EQPlayerUITests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() { continueAfterFailure = false }

    private func shot(_ name: String) {
        let dir = URL(fileURLWithPath: "/tmp/eqp-shots")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: dir.appendingPathComponent(name + ".png"))
    }

    private func button(_ label: String) -> XCUIElement { app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch }      // hearts and tabs count as switches, not buttons
    private func text(_ part: String) -> XCUIElement { app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }

    private func tap(_ e: XCUIElement, _ secs: Double = 20, file: StaticString = #filePath, line: UInt = #line) {
        if !e.waitForExistence(timeout: secs) { lost("\(e)", file: file, line: line) }
        e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    private func see(_ e: XCUIElement, _ secs: Double, _ what: String, file: StaticString = #filePath, line: UInt = #line) {
        if !e.waitForExistence(timeout: secs) { lost(what, file: file, line: line) }
    }

    /// The first of these that is in view, between the search box and the small player; scrolls down to find one.
    private func inView(_ q: XCUIElementQuery) -> XCUIElement {
        see(q.firstMatch, 20, "a song of 2 to 5 minutes")
        for _ in 0..<5 {
            for i in 0..<min(q.count, 15) {
                let e = q.element(boundBy: i), y = e.frame.midY / app.frame.height
                if y > 0.27, y < 0.75 { return e }
            }
            app.swipeUp()
            sleep(1)
        }
        return q.firstMatch
    }

    /// Where the song is, in seconds, from the slider on the big player ("0:12 of 3:20").
    private func position() -> Int {
        let e = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Position in the song'")).firstMatch
        see(e, 10, "the position in the song")
        var v = e.value as? String ?? ""
        if !v.contains(":") {       // not read from the slider: take the time that is written under it
            print("[screen] position reads: \(v)")
            v = app.webViews.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "[0-9]+:[0-5][0-9]")).firstMatch.label
        }
        let p = v.split(separator: " ").first.map { $0.split(separator: ":").compactMap { Int($0) } } ?? []
        return p.reduce(0) { $0 * 60 + $1 }
    }

    /// Types into the search box. The words of the last search are still there, also after the app was closed.
    private func search(_ words: String) {
        let q = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label == 'Search songs'")).firstMatch
        tap(q)
        sleep(1)
        let clear = button("Clear search")
        if clear.exists { tap(clear); sleep(1); tap(q); sleep(1) }
        q.typeText(words + "\n")
    }

    /// Says what was missing and what was on the screen instead.
    private func lost(_ what: String, file: StaticString, line: UInt) {
        shot("x-missing-\(line)")
        // Only what's in view: a long list would push the rest out of the log.
        let high = app.frame.height
        for l in app.debugDescription.split(separator: "\n") where l.contains("label:") {
            let place = String(l).components(separatedBy: "{{").last ?? "", corner = place.components(separatedBy: "}").first ?? ""
            let y = CGFloat(Double(corner.components(separatedBy: ", ").last ?? "") ?? 0)
            if y >= 0 && y < high { print("[screen] " + String(l.trimmingCharacters(in: .whitespaces).prefix(170))) }
        }
        XCTFail("Not on screen: \(what)", file: file, line: line)
    }

    func testSearchPlaySaveAndReopen() {
        app.launch()
        see(button("Find a song"), 60, "Find a song")
        sleep(3)
        shot("1-home-first")
        tap(button("Search"))
        search("daft punk")
        let like = button("Save to Liked Songs")
        see(like, 40, "a heart")
        sleep(3)
        shot("2-results")

        // Tap a song of a few minutes, then wait for it to play.
        tap(inView(app.webViews.buttons.matching(NSPredicate(format: "label MATCHES %@", "(?s).* · [2-4]:[0-5][0-9]"))))
        see(button("Pause"), 60, "the song starts playing")
        sleep(3)
        shot("3-playing")
        // The heart on the small player is right behind its title.
        let title = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Open the player'")).firstMatch
        see(title, 10, "the small player")
        let filled = button("Remove from Liked Songs")
        for n in 1...3 {
            print("[screen] tap \(n) on the heart behind \(title.frame)")
            title.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: 22, dy: 0)).tap()
            if filled.waitForExistence(timeout: 15) { break }
            shot("x-heart-\(n)")
        }
        see(filled, 1, "the filled heart")

        // Leave the app for a while: the music carries on.
        tap(app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Open the player'")).firstMatch)
        sleep(2)
        if FileManager.default.fileExists(atPath: "/tmp/eqp-silent") {
            print("[screen] music outside the app: not checked, because this Mac has no working sound")
        } else {
            let before = position()
            XCUIDevice.shared.press(.home)
            sleep(15)
            app.activate()
            sleep(2)
            let after = position()
            print("[screen] position before leaving: \(before) s, 17 s later: \(after) s")
            XCTAssertGreaterThan(after - before, 12, "the music keeps playing outside the app")
        }
        see(button("Pause"), 5, "still playing after coming back")
        tap(button("Close the player"))
        sleep(1)

        tap(button("Library"))
        see(text("Saved on this phone"), 60, "the liked song is saved on the phone")
        sleep(3)
        shot("4-library")
        tap(app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Liked Songs'")).firstMatch)
        sleep(2)
        shot("5-liked")
        tap(button("Equalizer"))
        sleep(1)
        shot("6-eq")
        tap(button("Choose a preset"))
        sleep(1)
        // The row above the sliders has the same names, and may go on past the edge. The list that just opened comes later.
        let hip = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] 'Hip-Hop'"))
        see(hip.firstMatch, 10, "the presets")
        tap(hip.allElementsBoundByIndex.last { app.frame.contains($0.frame) } ?? hip.firstMatch)
        sleep(3)
        for part in ["Sound mode", "Custom", "Bass", "Treble"] { see(button(part), 5, "the Equalizer's \(part)") }
        shot("7-eq-preset")
        // The mini player opens the big one.
        tap(app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Open the player'")).firstMatch)
        sleep(3)
        shot("8-player")

        // Close the app completely: the library, the EQ and the last song are still there.
        app.terminate()
        app.launch()
        tap(button("Home"), 60)          // it opens on the page it was closed on
        see(text("Your sound: Hip-Hop"), 40, "the EQ is kept")
        sleep(4)
        shot("9-home")
        tap(button("Library"))
        see(text("Saved on this phone"), 20, "the saved song is kept")
        tap(button("Play"))
        see(button("Pause"), 10, "the last song plays again from the phone")
    }

    /// YouTube can refuse one song after the other. The app then tries its other ways, goes on to the next song, and
    /// stops after a few. It has to stay usable all along, and play again as soon as songs are to be had.
    /// Tests run in the order of their names, and the first one needs an app that's new. So this one comes last.
    func testWhenSongsAreRefused() {
        let refuse = "/tmp/eqp-refuse"
        FileManager.default.createFile(atPath: refuse, contents: nil)
        defer { try? FileManager.default.removeItem(atPath: refuse) }
        app.launch()
        tap(button("Search"), 60)
        // Nothing the first test saved: a saved song plays without asking anyone. And songs that people put on SoundCloud
        // themselves, because YouTube refuses every song on GitHub's Macs, also when the app may ask again.
        search("phonk")
        see(button("Save to Liked Songs"), 40, "a heart")
        sleep(3)
        tap(inView(app.webViews.buttons.matching(NSPredicate(format: "label MATCHES %@", "(?s).* · [2-4]:[0-5][0-9]"))))
        for n in 1...9 {
            sleep(10)
            XCTAssertEqual(app.state, .runningForeground, "the app is still there after \(n * 10) s")
            if n == 1 || n == 4 { shot("17-refused-\(n)") }
            let close = button("Close the player"), song = text("Open the player")
            print("[screen] refused, \(n * 10) s: big player \(close.exists && close.isHittable), playing \(song.exists ? song.label : "-")")
        }
        if button("Close the player").exists, button("Close the player").isHittable { tap(button("Close the player")); sleep(1) }
        tap(button("Library"))
        tap(button("Equalizer"))
        see(button("Choose a preset"), 10, "the EQ screen opens")
        shot("18-after-refused")
        try? FileManager.default.removeItem(atPath: refuse)
        tap(button("Search"))
        sleep(1)
        tap(inView(app.webViews.buttons.matching(NSPredicate(format: "label MATCHES %@", "(?s).* · [2-4]:[0-5][0-9]"))))
        see(button("Pause"), 90, "songs play again")
        shot("19-plays-again")
    }

    /// Opens an artist and a playlist from the search, plays from them, and swipes back.
    func testVisitArtistAndPlaylist() {
        app.launch()
        tap(button("Search"), 60)
        search("daft punk")
        let artist = app.webViews.buttons.matching(NSPredicate(format: "label ENDSWITH ', Artist'")).firstMatch
        see(artist, 40, "an artist")
        sleep(3)
        shot("10-search")
        tap(artist)
        see(button("Follow"), 40, "the artist's page")
        sleep(4)
        shot("11-artist")
        tap(button("Follow"))
        see(button("Following"), 10, "the artist is followed")
        tap(button("Play"))         // the big one on the page comes before the small player's
        see(button("Pause"), 60, "the artist's songs play")
        sleep(4)
        shot("12-artist-playing")
        // The big player opens by itself when YouTube only lets its own player have a song. It would cover the page.
        let close = button("Close the player")
        if close.exists { tap(close); sleep(1) }
        app.swipeUp()
        sleep(2)
        shot("13-artist-more")
        tap(button("Back"))
        sleep(2)

        // The cards are in a row that goes on to the right.
        let lists = app.webViews.buttons.matching(NSPredicate(format: "label ENDSWITH ', Playlist' OR label ENDSWITH ', Album'"))
        see(lists.firstMatch, 10, "a playlist or album")
        for _ in 0..<4 where lists.firstMatch.frame.midX > app.frame.width { artist.swipeLeft(); sleep(1) }
        tap(lists.firstMatch)
        see(button("Save to library"), 40, "the playlist's page")
        // Its songs come a moment later. "Search" is gone from the screen by then, so these are the playlist's.
        see(app.webViews.buttons.matching(NSPredicate(format: "label MATCHES %@", "(?s).* · [0-9]+:[0-5][0-9]")).firstMatch, 60, "the playlist's songs")
        sleep(2)
        shot("14-playlist")
        // Back with a swipe from the left edge, like everywhere on the phone.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        see(text("Artists and playlists"), 10, "the search is back after the swipe")
        shot("15-back")
        tap(button("Library"))
        see(app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Daft Punk' AND label ENDSWITH 'Artist' AND NOT label CONTAINS ','")).firstMatch, 10, "the followed artist is in the library")
        shot("16-library")
    }
}
