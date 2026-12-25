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
    /// What can be tapped right now. Read from one description of the screen, because things may be moving.
    private func list(_ what: String) {
        let all = safari.debugDescription.split(separator: "\n").filter { $0.contains("label: '") && ($0.contains("Button,") || $0.contains("Cell,")) }
        print("[look] " + what + ": " + all.suffix(30).map { ($0.components(separatedBy: "label: '").last ?? "").prefix(28) }.joined(separator: " | "))
    }
    /// Something to tap in Safari's own menus: never just words, the page has the same ones.
    private func item(_ label: String) -> XCUIElement { safari.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@ AND elementType != 48", label)).firstMatch }
    private func wait(_ labels: [String], _ secs: Double) -> XCUIElement? {
        let end = Date().addingTimeInterval(secs)
        while Date() < end { for l in labels { let e = item(l); if e.exists && e.isHittable { return e } }; usleep(400_000) }
        return nil
    }
    private func open(_ url: String) {
        safari.launch()
        for l in ["Continue", "Not Now", "Close"] { let e = any(safari, l); if e.waitForExistence(timeout: 2) && e.isHittable { e.tap() } }          // the page has a "Close" too, out of sight
        XCUIDevice.shared.system.open(URL(string: url)!)
        sleep(4)
    }
    /// Goes to the Home Screen page with this icon. Right after leaving an app the icons can't be tapped yet.
    private func find(_ icon: XCUIElement) -> Bool {
        for n in 0..<6 {
            if n == 1 || n == 2 { home.swipeLeft() } else if n > 2 { home.swipeRight() }
            for _ in 0..<8 { if icon.exists && icon.isHittable { return true }; usleep(500_000) }
        }
        return false
    }
    private func lock() {
        let s = NSSelectorFromString("pressLockButton")
        if XCUIDevice.shared.responds(to: s) { XCUIDevice.shared.perform(s) } else { XCUIDevice.shared.press(.home) }
    }

    /// Everything the page asks for, in whichever app it's open.
    private func follow(_ app: XCUIApplication?, _ name: String, back: () -> Void) {
        XCTAssertTrue(reach("START", 60), "the page isn't ready: " + step())
        sleep(2); shot(name + "-start")
        for _ in 0..<5 {          // a tap can come before the page takes any
            (app ?? home).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if reach("RUNNING", 6) || step() != "START" { break }
        }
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
        forget()
        for _ in 0..<3 { open("http://localhost:8099/?auto"); if reach("START", 60) { break } }          // a slow Mac can lose the address
        follow(safari, "safari") { safari.activate() }
    }
    /// Safari's Share > Add to Home Screen, then the same from its icon.
    func test3HomeScreen() { fromHome { icon in
        self.follow(nil, "app") {
            XCUIDevice.shared.press(.home); sleep(1)
            XCTAssertTrue(self.find(icon), "the icon is gone"); icon.tap()
        }
    } }
    /// YouTube's own player inside the Home Screen app, in turn with SoundCloud songs.
    func test5YouTube() { fromHome { icon in
        XCTAssertTrue(self.reach("START", 90), "the page isn't ready: " + self.step()); sleep(2)
        for _ in 0..<5 { self.home.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); if self.reach("RUNNING", 6) || self.step() != "START" { break } }
        sleep(15); self.shot("yt-1")
        XCTAssertTrue(self.reach("HOME", 200), "didn't come to HOME: " + self.step()); self.shot("yt-2"); XCUIDevice.shared.press(.home)
        XCTAssertTrue(self.reach("BACK", 90), "didn't get through HOME: " + self.step()); XCTAssertTrue(self.find(icon), "the icon is gone"); icon.tap(); sleep(3); self.shot("yt-3")
        XCTAssertTrue(self.reach("DONE", 120), "didn't finish: " + self.step()); self.shot("yt-4")
    } }
    /// The tab bar in the Home Screen app: touched where it is on the screen, whatever iOS has been doing (taps.js).
    func test9Taps() { fromHome { icon in
        let w = self.home.frame.width, h = self.home.frame.height
        func at(_ i: Double, _ y: Double) { self.home.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w * (i + 0.5) / 4, dy: h - y)).tap() }
        var last = ""; let end = Date().addingTimeInterval(1200)
        while Date() < end && last != "DONE" {
            let s = self.step(); if s == last { usleep(200_000); continue }; last = s; print("[look] " + s)
            if s.hasPrefix("NAV") { self.shot("tap-" + s); for i in 0..<4 { at(Double(i), 62); usleep(900_000) }; self.shot("tap-" + s + "-after") }
            if s.hasPrefix("KEYS") { at(1, 62); sleep(1); at(1, 62); sleep(2); self.shot("tap-" + s) }
            if s.hasPrefix("HOME") || s.hasPrefix("KEYSHOME") { XCUIDevice.shared.press(.home); sleep(2); XCTAssertTrue(self.find(icon), "the icon is gone"); icon.tap() }
            if s.hasPrefix("AGAIN") { XCUIApplication(bundleIdentifier: "com.apple.webapp").terminate(); XCUIDevice.shared.press(.home); sleep(2); XCTAssertTrue(self.find(icon), "the icon is gone"); icon.tap() }
        }
        XCTAssertEqual(last, "DONE")
    } }
    /// SoundCloud's own player inside a page (sc-test.html): which starts iOS allows. It only finds out, so nothing here has to work.
    func test6SoundCloud() { soundCloud("sc-test.html", "TAP1") }
    /// The app itself: a tap on a song that only SoundCloud's own player can play.
    func test7SoundCloudApp() { soundCloud("?scapp", "TAPROW") }
    /// What the graphics chip gives a page, for "Voice only".
    func test8Gpu() { soundCloud("gpu-test.html", "RUN") }
    private func soundCloud(_ page: String, _ first: String) {
        forget(); for _ in 0..<3 { open("http://localhost:8099/" + page); if reach(first, 90) { break } }
        var last = ""; let end = Date().addingTimeInterval(420)
        while Date() < end && last != "DONE" {
            let s = step(); if s == last { usleep(300_000); continue }; last = s; print("[look] " + s)
            if s.hasPrefix("TAP") { sleep(1); for e in [safari.popovers.buttons.firstMatch, any(safari, "Close")] where e.exists && e.isHittable { e.tap(); sleep(1); break }      // a tip of Safari's own takes the tap otherwise
                shot("sc-" + s); safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); sleep(3); shot("sc-" + s + "-after") }
            if s == "HOME" { XCUIDevice.shared.press(.home) }
            if s == "BACK" { safari.activate() }
        }
        XCTAssertEqual(last, "DONE")
    }
    private func fromHome(_ then: (XCUIElement) -> Void) {
        forget(); open("http://localhost:8099/")
        var sheet: XCUIElement?
        for n in 1...4 where sheet == nil {          // on a slow Mac the menu or the sheet sometimes doesn't come
            if n > 1 { shot("add-none\(n)"); list("no share sheet, try \(n)"); safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)).tap(); sleep(3) }
            guard let menu = bar("Share") ?? bar("More") ?? bar("Page Menu") else { continue }
            let direct = menu.label == "Share"; menu.tap(); sleep(1)
            if !direct { guard let s = wait(["Share"], 10) else { continue }; s.tap() }
            sheet = wait(["Add to Home Screen", "View More", "Edit Actions…"], 40)
        }
        guard var add = sheet else { shot("add-none"); return XCTFail("the share sheet didn't open") }
        shot("add-sheet")
        for _ in 0..<5 where add.label.lowercased() != "add to home screen" {
            add.tap(); sleep(2)
            if let a = wait(["Add to Home Screen"], 6) { add = a; break }
            safari.swipeUp(); sleep(1)
            if let a = wait(["Add to Home Screen", "View More", "Edit Actions…"], 4) { add = a }
        }
        shot("add-list"); list("the share sheet")
        XCTAssertEqual(add.label.lowercased(), "add to home screen"); add.tap(); sleep(3); shot("add-name"); list("adding it")
        guard let ok = wait(["Add"], 15) else { return XCTFail("no Add button") }
        for _ in 0..<120 where !ok.isEnabled { usleep(500_000) }          // grey until Safari has read the page's name and icon
        shot("add-ready"); XCTAssertTrue(ok.isEnabled, "Add stays grey"); ok.tap()
        sleep(3); XCUIDevice.shared.press(.home); sleep(2)
        let icon = home.icons["EQ Player"].firstMatch
        let there = find(icon)
        shot("add-icon"); XCTAssertTrue(there, "no icon"); forget(); icon.tap()          // Safari's page has left its own START
        then(icon)
    }
    /// Hides Safari's bar with its own menu, then uses the app's buttons, which sit where the bar was.
    func test4Bar() {
        forget(); open("http://localhost:8099/"); sleep(4); shot("bar-1before"); list("before")
        func shown() -> Bool { ["Page Menu", "Share", "More", "Tabs"].contains { bar($0)?.isHittable == true } }
        func hide(_ n: String) -> Bool {
            guard let menu = bar("Page Menu") ?? bar("More") else { list("no menu " + n); return false }
            print("[look] menu button: \(menu.label) at \(menu.frame)"); menu.tap(); sleep(2); shot("bar-menu" + n); list("the menu " + n)
            var h = wait(["Hide Toolbar"], 4)
            if h == nil, let more = safari.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] 'More' AND elementType != 48")).allElementsBoundByIndex.last(where: { $0.isHittable }) {
                print("[look] More at \(more.frame)"); more.tap(); sleep(2); shot("bar-more" + n); list("after More " + n); h = wait(["Hide Toolbar"], 6)
            }
            guard let x = h else { return false }
            print("[look] Hide Toolbar at \(x.frame)"); x.tap(); sleep(3); return true
        }
        guard hide("1") else { return XCTFail("no Hide Toolbar") }
        shot("bar-2hidden"); print("[look] bar shown after hiding: \(shown())")
        for name in ["Search", "Library", "Equalizer", "Home"] {
            let b = safari.webViews.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] %@", name)).allElementsBoundByIndex.last { $0.isHittable && $0.frame.midY > safari.frame.height - 130 }
            print("[look] \(name): \(b.map { "\($0.frame)" } ?? "none")"); b?.tap(); sleep(2); shot("bar-3" + name); print("[look] bar shown after \(name): \(shown())")
        }
        safari.swipeUp(); sleep(1); safari.swipeDown(); sleep(1); print("[look] bar shown after scrolling: \(shown())")
        XCUIDevice.shared.press(.home); sleep(2); safari.activate(); sleep(3); shot("bar-4again"); print("[look] bar shown after leaving and coming back: \(shown())")
        XCUIDevice.shared.system.open(URL(string: "http://localhost:8099/")!); sleep(6); shot("bar-5link"); print("[look] bar shown after opening the address again: \(shown())")
        if !shown() { safari.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.995)).tap(); sleep(2); shot("bar-6back"); print("[look] bar shown after a tap at the bottom edge: \(shown())") }
    }
}
