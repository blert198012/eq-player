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

    private func button(_ label: String) -> XCUIElement { app.webViews.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch }
    private func text(_ part: String) -> XCUIElement { app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }

    private func tap(_ e: XCUIElement, _ secs: Double = 20, file: StaticString = #filePath, line: UInt = #line) {
        if !e.waitForExistence(timeout: secs) { shot("missing"); XCTFail("Not on screen: \(e)", file: file, line: line) }
        e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }

    func testSearchPlaySaveAndReopen() {
        app.launch()
        XCTAssertTrue(button("Find a song").waitForExistence(timeout: 60))
        shot("1-home-first")
        tap(button("Search"))
        tap(button("SoundCloud"))
        let q = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.searchField.rawValue, XCUIElement.ElementType.textField.rawValue])).firstMatch
        tap(q)
        sleep(1)
        q.typeText("lofi beats\n")
        let like = button("Save to Liked Songs")
        XCTAssertTrue(like.waitForExistence(timeout: 40))
        sleep(3)
        shot("2-results")

        // Tap the first song (just left of its heart), then wait for it to play.
        let w = app.windows.firstMatch.frame.width
        like.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: -w * 0.5, dy: 0)).tap()
        XCTAssertTrue(button("Pause").waitForExistence(timeout: 60), "the song starts playing")
        sleep(3)
        shot("3-playing")
        tap(like)
        XCTAssertTrue(button("Remove from Liked Songs").waitForExistence(timeout: 10))

        tap(button("Library"))
        XCTAssertTrue(text("Saved on this phone").waitForExistence(timeout: 60), "the liked song is saved on the phone")
        sleep(3)
        shot("4-library")
        tap(text("Liked Songs"))
        sleep(2)
        shot("5-liked")
        tap(button("Equalizer"))
        sleep(1)
        shot("6-eq")
        tap(button("Presets"))
        sleep(1)
        tap(button("Hip-Hop"))
        sleep(3)
        shot("7-eq-preset")
        // The mini player opens the big one.
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.865)).tap()
        sleep(3)
        shot("8-player")

        // Close the app completely: the library, the EQ and the last song are still there.
        app.terminate()
        app.launch()
        XCTAssertTrue(text("EQ: Hip-Hop").waitForExistence(timeout: 40), "the EQ is kept")
        sleep(4)
        shot("9-home")
        tap(button("Library"))
        XCTAssertTrue(text("Saved on this phone").waitForExistence(timeout: 20), "the saved song is kept")
        tap(button("Play"))
        XCTAssertTrue(button("Pause").waitForExistence(timeout: 10), "the last song plays again from the phone")
    }
}
