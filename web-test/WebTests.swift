import XCTest

/// Opens the website on an iPhone simulator. The page plays by itself after one tap (auto.js) and says in /tmp/webt/step
/// what it waits for: the Home button, a locked phone, or being opened again.
final class WebTests: XCTestCase {
    private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari"), home = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private let dir = URL(fileURLWithPath: "/tmp/webt")

    private func shot(_ name: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: dir.appendingPathComponent(name + ".png")) }
    private func step() -> String { (try? String(contentsOf: dir.appendingPathComponent("step"), encoding: .utf8)) ?? "" }
    private func forget() { try? FileManager.default.removeItem(at: dir.appendingPathComponent("step")) }
    @discardableResult private func reach(_ s: String, _ secs: Double) -> Bool {
        let end = Date().addingTimeInterval(secs)
        while Date() < end { if step() == s { return true }; usleep(300_000) }
        return false
    }
    private func any(_ app: XCUIApplication, _ label: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch }
    /// A button of Safari's own bar. The page has buttons and words with the same names.
    private func bar(_ label: String) -> XCUIElement? {
        let h = safari.frame.height
        return safari.buttons.matching(NSPredicate(format: "label ==[c] %@", label)).allElementsBoundByIndex.last { $0.frame.midY > h - 110 || $0.frame.midY < 70 }
    }
    private func list(_ what: String) {
        print("[look] " + what + ": " + safari.buttons.allElementsBoundByIndex.suffix(24).map { "\($0.label.prefix(30)) \(Int($0.frame.midX)),\(Int($0.frame.midY))" }.joined(separator: " | "))
    }
    private func open(_ url: String) {
        safari.launch()
        for l in ["Continue", "Not Now", "Close"] where any(safari, l).waitForExistence(timeout: 2) { any(safari, l).tap() }
        XCUIDevice.shared.system.open(URL(string: url)!)
        sleep(4)
    }
    private func lock() {
        let s = NSSelectorFromString("pressLockButton")
        if XCUIDevice.shared.responds(to: s) { XCUIDevice.shared.perform(s) } else { XCUIDevice.shared.press(.home) }
    }

    /// Everything the page asks for, in whichever app it's open.
    private func follow(_ app: XCUIApplication?, _ name: String, back: () -> Void) {
        XCTAssertTrue(reach("START", 60), "the page isn't ready: " + step())
        shot(name + "-start")
        (app ?? home).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(reach("HOME", 240), "didn't come to HOME: " + step())
        shot(name + "-playing")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(reach("BACK", 120), "didn't get through HOME: " + step())
        shot(name + "-home")
        back()
        XCTAssertTrue(reach("LOCK", 120), "didn't come to LOCK: " + step())
        lock(); sleep(2); shot(name + "-locked")
        XCTAssertTrue(reach("BACK2", 120), "didn't get through LOCK: " + step())
        lock(); sleep(1); shot(name + "-lockscreen")
        XCUIDevice.shared.press(.home); sleep(1); XCUIDevice.shared.press(.home); sleep(1)
        back()
        XCTAssertTrue(reach("DONE", 120), "didn't finish: " + step())
        shot(name + "-end")
    }

    func test1Look() {
        open("http://localhost:8099/")
        shot("look-home")
    }
    func test2Safari() {
        forget(); open("http://localhost:8099/?auto")
        follow(safari, "safari") { safari.activate() }
    }
    /// Safari's Share > Add to Home Screen, then the same from its icon.
    func test3HomeScreen() {
        forget(); open("http://localhost:8099/")
        list("Safari's buttons")
        for l in ["Share", "More", "Page Menu", "Menu"] {
            guard let b = bar(l) else { continue }
            b.tap(); sleep(2); shot("add-" + l); list("after " + l)
            if l != "Share" { let s = safari.buttons.matching(NSPredicate(format: "label ==[c] 'Share'")).firstMatch; if s.waitForExistence(timeout: 3) { s.tap(); sleep(2); shot("add-share2"); list("after Share") } }
            break
        }
        let add = any(safari, "Add to Home Screen")
        for _ in 0..<4 where !(add.exists && add.isHittable) { safari.swipeUp(); sleep(1) }
        for l in ["View More", "More"] where !add.exists && any(safari, l).exists { any(safari, l).tap(); sleep(1) }
        shot("add-list"); if !add.exists { list("no Add to Home Screen") }
        XCTAssertTrue(add.waitForExistence(timeout: 5), "no Add to Home Screen"); add.tap(); sleep(2); shot("add-sheet")
        let ok = any(safari, "Add"); if ok.waitForExistence(timeout: 8) { ok.tap() } else { any(home, "Add").tap() }
        sleep(3); XCUIDevice.shared.press(.home); sleep(2)
        let icon = home.icons["EQ Player"].firstMatch
        for _ in 0..<3 where !(icon.exists && icon.isHittable) { home.swipeLeft(); sleep(1) }
        shot("add-icon"); XCTAssertTrue(icon.exists, "no icon"); icon.tap()
        follow(nil, "app") {
            XCUIDevice.shared.press(.home); sleep(1)
            for _ in 0..<3 where !(icon.exists && icon.isHittable) { home.swipeLeft(); sleep(1) }
            icon.tap()
        }
    }
}
