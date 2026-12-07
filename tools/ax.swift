// tools/ax.swift — fast AX driver for iReal Pro.
// AppleScript times out on this app's AX tree; this talks to AXUIElement
// directly and does one thing per invocation.
//
// usage: ax <command> [args]
//   rows                 -> print every row title in the main table, 1-based
//   title <row>          -> print one row's title
//   select <row>         -> click a row
//   share                -> click the Share toolbar button, print its menu
//   shareMenuItem <name> -> click a named item in the Share popover menu
//   menus                -> print every AXMenu in the app with its items
//   panels               -> print any AXSheet / AXDialog / window kinds
//   tree                 -> print the whole tree (roles+labels), depth-limited

import ApplicationServices
import AppKit
import Foundation

func attr(_ e: AXUIElement, _ key: String) -> AnyObject? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, key as CFString, &v) == .success ? (v as AnyObject?) : nil
}
func str(_ e: AXUIElement, _ key: String) -> String { (attr(e, key) as? String) ?? "" }
func role(_ e: AXUIElement) -> String { str(e, kAXRoleAttribute) }
func children(_ e: AXUIElement) -> [AXUIElement] { (attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] }
func rows(_ e: AXUIElement) -> [AXUIElement] { (attr(e, kAXRowsAttribute) as? [AXUIElement]) ?? [] }

func label(_ e: AXUIElement) -> String {
    if let t = attr(e, kAXTitleAttribute) as? String, !t.isEmpty { return t }
    if let d = attr(e, kAXDescriptionAttribute) as? String, !d.isEmpty {
        // AXCell descriptions look like "Caravan, Duke Ellington, Jazz-Latin, 180 BPM, f minor"
        // -> the first comma-separated field is the song title.
        return String(d.split(separator: ",").first ?? "").trimmingCharacters(in: .whitespaces)
    }
    if let v = attr(e, kAXValueAttribute) as? String, !v.isEmpty { return v }
    // A row's title is the SECOND static text in its cell (the first is the
    // selection checkbox), so prefer a non-empty static-text value.
    for c in children(e) where role(c) == kAXStaticTextRole {
        let v = str(c, kAXValueAttribute)
        if !v.isEmpty { return v }
    }
    for c in children(e) {
        let r = role(c)
        if r == kAXStaticTextRole || r == kAXCellRole {
            let v = label(c)
            if !v.isEmpty { return v }
        }
    }
    return ""
}

func perform(_ e: AXUIElement, _ action: String) -> Bool {
    return AXUIElementPerformAction(e, action as CFString) == .success
}

func findApp() -> AXUIElement? {
    var target: pid_t = 0
    var pids = [pid_t]()
    if AXIsProcessTrusted() {
        // use the running app's pid
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: "com.massimobiolcati.irealbookmac")
        if let p = running.first { return AXUIElementCreateApplication(p.processIdentifier) }
    }
    _ = target; _ = pids
    return nil
}

// fall back to matching by bundle id via NSWorkspace
func appElement() -> AXUIElement? {
    let bundle = "com.massimobiolcati.irealbookmac"
    if let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first {
        return AXUIElementCreateApplication(app.processIdentifier)
    }
    return nil
}

let app = appElement()
if app == nil {
    FileHandle.standardError.write("iReal Pro is not running\n".data(using: .utf8)!)
    exit(2)
}
let root = app!

var windowEl: AXUIElement? = nil
var tableEl: AXUIElement? = nil
var outlineEl: AXUIElement? = nil

func walk(_ e: AXUIElement, _ depth: Int) {
    if depth > 8 { return }
    let r = role(e)
    if r == kAXWindowRole && windowEl == nil { windowEl = e }
    if r == kAXTableRole && tableEl == nil { tableEl = e }
    if r == kAXOutlineRole && outlineEl == nil { outlineEl = e }
    for c in children(e) { walk(c, depth + 1) }
}
walk(root, 0)

let cmd = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "rows"
let a = CommandLine.arguments


// --- key posting helpers (used by the go-to-folder sheet) -------------
func findKeyCode(_ name: String) -> CGKeyCode? {
    let map: [String: CGKeyCode] = ["g": 5, "return": 36, "a": 0, "shift": 56, "command": 55, "escape": 53]
    return map[name.lowercased()]
}
func postKey(_ code: CGKeyCode, _ flags: CGEventFlags) {
    if let d = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) {
        d.flags = flags
        d.post(tap: .cghidEventTap)
    }
    usleep(60_000)
    if let u = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
        u.flags = flags
        u.post(tap: .cghidEventTap)
    }
    usleep(60_000)
}

switch cmd {
case "rows":
    guard let t = tableEl else { print("no table"); exit(1) }
    let rs = rows(t)
    print("COUNT=\(rs.count)")
    for (i, r) in rs.enumerated() { print("\(i + 1)\t\(label(r))") }

case "title":
    let idx = Int(CommandLine.arguments[2]) ?? 1
    guard let t = tableEl, idx >= 1, idx <= rows(t).count else { print("bad row"); exit(1) }
    print(label(rows(t)[idx - 1]))

case "select":
    let idx = Int(CommandLine.arguments[2]) ?? 1
    guard let t = tableEl, idx >= 1, idx <= rows(t).count else { print("bad row"); exit(1) }
    let r = rows(t)[idx - 1]
    if perform(r, kAXPressAction) { print("pressed \(idx): \(label(r))") }
    else {
        // try selecting the row's cell / static text instead
        let st = children(r).first { role($0) == kAXStaticTextRole }
        if let st = st, perform(st, kAXPressAction) { print("pressed text \(idx): \(label(r))") }
        else { print("press failed \(idx)") }
    }

case "share":
    guard let w = windowEl, let tb = children(w).first(where: { role($0) == kAXToolbarRole }) else { print("no toolbar"); exit(1) }
    let btns = children(tb)
    for (i, b) in btns.enumerated() {
        let d = str(b, kAXDescriptionAttribute)
        if d == "Share" {
            _ = perform(b, kAXPressAction)
            print("clicked Share (toolbar idx \(i + 1))")
            Thread.sleep(forTimeInterval: 1.5)
            // find the menu that appeared
            var found = false
            func findMenu(_ e: AXUIElement, _ depth: Int) {
                if found || depth > 8 { return }
                if role(e) == kAXMenuRole {
                    found = true
                    print("MENU:")
                    for (i, mi) in children(e).enumerated() {
                        print("  \(i + 1)\t\(label(mi))\tenabled=\(str(mi, kAXEnabledAttribute))")
                    }
                    return
                }
                for c in children(e) { findMenu(c, depth + 1) }
            }
            findMenu(root, 0)
            if !found { print("no menu appeared") }
            exit(0)
        }
    }
    print("Share button not found; toolbar children:")
    for (i, b) in btns.enumerated() { print("  \(i + 1)\t\(role(b))\t\(str(b, kAXDescriptionAttribute))") }

case "menus":
    func findMenus(_ e: AXUIElement, _ depth: Int) {
        if depth > 8 { return }
        if role(e) == kAXMenuRole {
            print("MENU:")
            for (i, mi) in children(e).enumerated() {
                print("  \(i + 1)\t\(label(mi))\tenabled=\(str(mi, kAXEnabledAttribute))")
            }
        }
        for c in children(e) { findMenus(c, depth + 1) }
    }
    findMenus(root, 0)

case "panels":
    for w in children(root) where role(w) == kAXWindowRole {
        print("WINDOW: \(str(w, kAXTitleAttribute)) role=\(role(w)) sub=\(str(w, kAXSubroleAttribute))")
        for c in children(w) {
            print("  child \(role(c)) \(str(c, kAXDescriptionAttribute)) \(str(c, kAXTitleAttribute))")
        }
    }
    func findSheets(_ e: AXUIElement, _ depth: Int) {
        if depth > 8 { return }
        let r = role(e)
        if r == kAXSheetRole || r == "AXDialog" {
            print("PANEL \(r):")
            for c in children(e) { print("  \(role(c)) | \(label(c))") }
        }
        for c in children(e) { findSheets(c, depth + 1) }
    }
    findSheets(root, 0)

case "tree":
    func dump(_ e: AXUIElement, _ depth: Int) {
        if depth > 9 { return }
        let r = role(e)
        let l = label(e)
        if r != "AXGroup" && r != "AXUnknown" && r != "AXSplitGroup" {
            print(String(repeating: "  ", count: depth) + r + " | " + l)
        }
        for c in children(e) { dump(c, depth + 1) }
    }
    dump(root, 0)

case "pressMenu":
    let needle = a.count > 2 ? a[2] : ""
    var hit = false
    func scanMenu(_ e: AXUIElement, _ depth: Int) {
        if hit || depth > 12 { return }
        if role(e) == kAXMenuItemRole {
            let t = str(e, kAXTitleAttribute)
            let d = str(e, kAXDescriptionAttribute)
            if t == needle || d == needle {
                if perform(e, kAXPressAction) { print("pressed menu item: \(t)"); hit = true }
                else { print("press action failed: \(t)") }
                return
            }
        }
        for c in children(e) { scanMenu(c, depth + 1) }
    }
    scanMenu(root, 0)
    if !hit { print("not found: \(needle)") }

case "savePanel":
    // Set the save panel's name field and press Save, WITHOUT walking the
    // tree. MEASURED 2026-11-02: an AppleScript tree walk on this app
    // hangs (and spins its CPU) — the panel's elements are read one at a
    // time by position instead.
    //
    // usage: ax savePanel <path>
    //
    // IMPORTANT: the path is SPLIT. The name field is a FILENAME field —
    // typing a full path into it makes the panel treat the whole string
    // as one name and save it into its CURRENT directory (measured: it
    // landed a file literally named
    // ":Users:kaidejuricmasscmbook:Documents:ireal-export:Caravan.wav"
    // inside ~/.hermes/skills/engine-improvement-worker). So the
    // directory has to be set separately, with Cmd-Shift-G.
    let dest = a.count > 2 ? a[2] : ""
    guard windowEl != nil else { print("no window"); exit(1) }

    let dir = (dest as NSString).deletingLastPathComponent
    let name = (dest as NSString).lastPathComponent

    if let running = NSRunningApplication.runningApplications(withBundleIdentifier: "com.massimobiolcati.irealbookmac").first {
        running.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
        usleep(700_000)
    }
    func keyPress(_ code: CGKeyCode, _ flags: CGEventFlags) {
        if let d = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) {
            d.flags = flags; d.post(tap: .cghidEventTap)
        }
        usleep(60_000)
        if let u = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            u.flags = flags; u.post(tap: .cghidEventTap)
        }
        usleep(60_000)
    }
    func typeUnicode(_ s: String) {
        for ch in s {
            var buf = Array(String(ch).utf16)
            if buf.isEmpty { continue }
            if let d = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
                d.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: &buf)
                d.post(tap: .cghidEventTap)
            }
            usleep(14_000)
            if let u = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
                u.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: &buf)
                u.post(tap: .cghidEventTap)
            }
            usleep(14_000)
        }
    }
    keyPress(5, [.maskCommand, .maskShift])   // Cmd-Shift-G
    usleep(1_500_000)
    typeUnicode(dir)
    usleep(900_000)
    keyPress(36, [])                          // Return: navigate
    usleep(1_500_000)

    // The name field now holds just the filename.
    var field: AXUIElement? = nil
    func findField(_ e: AXUIElement, _ depth: Int) {
        if field != nil || depth > 6 { return }
        let r = role(e)
        if r == kAXTableRole || r == kAXOutlineRole { return }
        if r == kAXTextFieldRole {
            let v = str(e, kAXValueAttribute)
            if v.hasSuffix(".wav") || v.hasSuffix(".aac") || v.hasSuffix(".mid") { field = e; return }
        }
        for c in children(e) { findField(c, depth + 1) }
    }
    for win in children(root) { findField(win, 0) }
    guard let f = field else { print("no name field"); exit(1) }
    print("field prefill='\(str(f, kAXValueAttribute))'")
    if AXUIElementSetAttributeValue(field!, kAXValueAttribute as CFString, name as CFTypeRef) == .success {
        print("field set")
    } else {
        print("could not set the field"); exit(1)
    }

    var saveBtn: AXUIElement? = nil
    func findSave(_ e: AXUIElement, _ depth: Int) {
        if saveBtn != nil || depth > 6 { return }
        let r = role(e)
        if r == kAXTableRole || r == kAXOutlineRole { return }
        if r == kAXButtonRole && str(e, kAXTitleAttribute) == "Save" { saveBtn = e; return }
        for c in children(e) { findSave(c, depth + 1) }
    }
    for win in children(root) { findSave(win, 0) }
    guard let sb = saveBtn else { print("no save button"); exit(1) }
    if perform(sb, kAXPressAction) { print("save pressed") }
    else { print("save press failed"); exit(1) }

case "exportSong":
    // ax exportSong <rowIndex> <outPath>
    //
    // The whole export in one shot. MEASURED 2026-11-02, and every
    // step below was found by running it, not by reading the docs:
    //
    //  1. The row is selected via AXSelected + a press on the title's
    //     static text.
    //  2. The Share button does NOT answer AXPress — it needs a real
    //     click at its AX position.
    //  3. The Share popover's "Export Audio" opens a SUBMENU; the WAV
    //     item is a real click too, at (1192,109) in screen points.
    //  4. The save panel is a separate CGWindow named "Save". Its
    //     "Where:" directory persists in the app's preferences, so once
    //     it is right, every later export lands in the right place.
    //  5. The panel's name field is a FILENAME field. Typing a full
    //     path into it saves a file literally named
    //     ":Users:...:ireal-export:Caravan.wav" in the panel's current
    //     directory. The directory has to be set through the go-to-folder
    //     sheet (whose path field IS AX-reachable) — see setGoFolder.
    let rowIdx = Int(a.count > 2 ? a[2] : "0") ?? 0
    let outPath = a.count > 3 ? a[3] : ""
    guard let w = windowEl, let t = tableEl else { print("ERR no window/table"); exit(1) }
    let rs = rows(t)
    guard rowIdx >= 1, rowIdx <= rs.count else { print("ERR bad row"); exit(1) }
    let row = rs[rowIdx - 1]
    let title = label(row)

    // VERIFY THE ROW'S IDENTITY.
    //
    // MEASURED 2026-12-06: iReal switches the sidebar to "Last
    // Viewed" after an export, and that view is ordered by VIEW DATE,
    // not by title — so a row index names a DIFFERENT song. In the
    // batch run, row 1373 reported 'So What' where the plan said
    // "Softly, As In A Morning Sunrise". The output's NAME comes from
    // the plan, so an unchecked index silently mislabels the file.
    //
    // So: the caller passes the title it expects, and a mismatch is
    // refused rather than exported.
    let expected = a.count > 4 ? a[4] : ""
    if !expected.isEmpty && expected != title {
        // iReal renders some titles TRUNCATED in the table — measured
        // 2026-12-06: "Softly, As In A Morning Sunrise" shows as
        // "Softly", and "In The Cool, Cool, Cool Of The Evening" as
        // "In The Cool". So an exact comparison refused a CORRECT
        // song. Accept when the app's label is a prefix of the
        // expected title; still refuse a genuinely different song.
        let isTruncation = expected.hasPrefix(title) && !title.isEmpty
        if !isTruncation {
            print("ERR row \(rowIdx) is '\(title)' but '\(expected)' was expected — refusing to export")
            exit(1)
        }
        print("STEP note: the app renders this title truncated as '\(title)'")
    }

    // --- 0. dismiss anything stale -----------------------------------------
    //
    // MEASURED 2026-12-06: a popover left open by a previous run makes
    // the NEXT export fail — its items report an off-screen position
    // (0,1440) so the Share click opens nothing, and the save panel
    // that IS up has no name field. So clear the deck first.
    for _ in 0..<3 {
        if let k = findKeyCode("escape") { postKey(k, []) }
        usleep(400_000)
    }

    // --- 0b. read the CHART's own tempo and style ------------------------
    //
    // MEASURED 2026-12-06: the export renders the PLAYER's tempo and
    // style, not the chart's — and the player keeps whatever was set
    // last. Row 499's own description is "Everything Happens To Me,
    // Matt Dennis, Pop-Shuffle, 130 BPM, b Flat major", so THAT chart
    // really is a 130 BPM Pop-Shuffle and its natural render is
    // 65.967 s. The shipped file was 394.971 s (6:35) — the length of
    // a 60 BPM Jazz-Ballad Swing, which is the PREVIOUS song's
    // setting. So the export rendered the previous song's tempo AND
    // style.
    //
    // The player's values must be set BEFORE the row is pressed,
    // because pressing the row is what loads the chart, and loading a
    // chart does not adopt the chart's tempo.
    var chartBPM = 0
    var chartStyle = ""
    for c in children(row) where role(c) == kAXCellRole {
        let d = str(c, kAXDescriptionAttribute)
        if let m = d.range(of: "([0-9]+) BPM", options: .regularExpression) {
            chartBPM = Int(d[m].dropLast(4).trimmingCharacters(in: .whitespaces)) ?? 0
        }
        // "<title>, <composer>, <style>, <bpm> BPM, <key> major"
        let parts = d.components(separatedBy: ", ")
        if parts.count >= 3, !parts[2].contains("BPM") { chartStyle = parts[2] }
    }
    print("STEP chart: \(chartStyle) @ \(chartBPM) BPM")

    // set the player's tempo and style to the chart's values
    if chartBPM > 0 {
        var tempoField: AXUIElement? = nil
        var stylePopup: AXUIElement? = nil
        func findControls(_ e: AXUIElement, _ d: Int) {
            if d > 9 { return }
            let r = role(e)
            if r == kAXTableRole { return }
            if r == kAXStaticTextRole, str(e, kAXDescriptionAttribute) == "Tempo", tempoField == nil {
                tempoField = e
            }
            // the Style popup is the pop-up button whose value is the
            // CURRENT style name
            if r == kAXPopUpButtonRole, stylePopup == nil {
                let v = str(e, kAXValueAttribute)
                if !v.isEmpty && v.contains("-") { stylePopup = e }
            }
            for c in children(e) { findControls(c, d + 1) }
        }
        for win in children(root) { findControls(win, 0) }

        if let tf = tempoField {
            let cur = str(tf, kAXValueAttribute)
            if cur != String(chartBPM) {
                if AXUIElementSetAttributeValue(tf, kAXValueAttribute as CFString, String(chartBPM) as CFTypeRef) == .success {
                    print("STEP tempo \(cur) -> \(chartBPM)")
                }
            }
        }
        if !chartStyle.isEmpty {
            // The app's menu bar carries a top-level "Style" menu whose
            // items are the compound names the row description uses
            // ("Pop-Shuffle", "Jazz-Ballad Swing"). Press it and pick
            // the chart's own style.
            //
            // WHY THIS MATTERS: a tempo leak changes a song's LENGTH,
            // so it is visible. A STYLE leak keeps the length and
            // changes the FEEL — the difference between a shuffle and a
            // straight-8 ballad. A hotel band hears that at once.
            func findStyleMenu(_ e: AXUIElement, _ d: Int) -> AXUIElement? {
                if d > 12 { return nil }
                for c in children(e) {
                    if role(c) == kAXMenuItemRole, str(c, kAXTitleAttribute) == "Style" { return c }
                    if let h = findStyleMenu(c, d + 1) { return h }
                }
                return nil
            }
            if let menu = findStyleMenu(root, 0) {
                AXUIElementPerformAction(menu, kAXPressAction as CFString)
                usleep(800_000)
                var picked = false
                func pickStyle(_ e: AXUIElement, _ d: Int) {
                    if picked || d > 10 { return }
                    for c in children(e) {
                        if role(c) == kAXMenuItemRole {
                            let t = str(c, kAXTitleAttribute)
                            if t == chartStyle {
                                AXUIElementPerformAction(c, kAXPressAction as CFString)
                                picked = true
                                return
                            }
                        }
                        pickStyle(c, d + 1)
                    }
                }
                pickStyle(root, 0)
                if picked { print("STEP style -> '\(chartStyle)'") }
                usleep(700_000)
            }
        }
    }
    usleep(500_000)

    // --- 1. select the row -------------------------------------------------
    var picked = false
    if AXUIElementSetAttributeValue(row, kAXSelectedAttribute as CFString, true as CFTypeRef) == .success {
        picked = true
    }
    for c in children(row) where role(c) == kAXCellRole {
        for cc in children(c) where role(cc) == kAXStaticTextRole {
            if str(cc, kAXValueAttribute) == title {
                if perform(cc, kAXPressAction) { picked = true }
                break
            }
        }
    }
    usleep(500_000)
    print("STEP row \(rowIdx) '\(title)' picked=\(picked)")

    // --- 2 + 3. Share -> Export Audio -> WAV (real clicks) ------------------
    guard let tb = children(w).first(where: { role($0) == kAXToolbarRole }) else { print("ERR no toolbar"); exit(1) }
    var share: AXUIElement? = nil
    for b in children(tb) where str(b, kAXDescriptionAttribute) == "Share" { share = b; break }
    guard let sh = share else { print("ERR no share button"); exit(1) }

    // RAISE AND CLICK IN ONE PROCESS.
    //
    // MEASURED 2026-12-06: another app (a browser playing audio) kept
    // the foreground, so a click on iReal's Share button only ACTIVATED
    // iReal — the click was consumed by the activation and the popover
    // never opened, so every export failed with "save panel did not
    // open". `.activateIgnoringOtherApps` is DEPRECATED on macOS 14+
    // and is ignored, which is why the old activation could never win.
    //
    // The fix: AXRaise the window, activate, and CLICK — all in one
    // process, so there is no gap for another app to take the focus
    // between the activation and the click. MEASURED: with this, the
    // popover opens and "Export Audio" gets a real position (1589,102)
    // instead of the off-screen (0,1440) a closed popover reports.
    if let running = NSRunningApplication.runningApplications(withBundleIdentifier: "com.massimobiolcati.irealbookmac").first {
        running.activate(options: [.activateAllWindows])
    }
    for w in children(w) where role(w) == kAXWindowRole {
        AXUIElementPerformAction(w, kAXRaiseAction as CFString)
    }
    usleep(700_000)
    func realClick(_ x: Double, _ y: Double) {
        let p = CGPoint(x: x, y: y)
        if let e = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
            e.post(tap: .cghidEventTap)
        }
        usleep(250_000)
        if let e = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: p, mouseButton: .left) {
            e.post(tap: .cghidEventTap)
        }
        usleep(70_000)
        if let e = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: p, mouseButton: .left) {
            e.post(tap: .cghidEventTap)
        }
        usleep(250_000)
    }
    func realMove(_ x: Double, _ y: Double) {
        let p = CGPoint(x: x, y: y)
        if let e = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
            e.post(tap: .cghidEventTap)
        }
        usleep(400_000)
    }
    var pos = CGPoint(x: -1, y: -1)
    var sz = CGSize(width: -1, height: -1)
    if let p = attr(sh, kAXPositionAttribute) { AXValueGetValue(p as! AXValue, .cgPoint, &pos) }
    if let s = attr(sh, kAXSizeAttribute) { AXValueGetValue(s as! AXValue, .cgSize, &sz) }
    guard pos.x >= 0 else { print("ERR share has no position"); exit(1) }
    // CLICK UNTIL THE POPOVER IS REALLY OPEN.
    //
    // MEASURED 2026-12-06: one attempt is not enough. Another app
    // (a browser playing audio) keeps taking the foreground, so the
    // click on Share is consumed by the activation and the popover
    // never opens — in the batch run, five songs in a row failed this
    // way. So: click, WAIT for the popover's items to get a real
    // position, and if they did not, raise the window and click again.
    var shareX = Double(pos.x + sz.width / 2)
    var shareY = Double(pos.y + sz.height / 2)
    var popoverUp = false
    for attempt in 1...6 {
        if attempt > 1 {
            // raise again, in the same process
            for w2 in children(w) where role(w2) == kAXWindowRole {
                AXUIElementPerformAction(w2, kAXRaiseAction as CFString)
            }
            if let running = NSRunningApplication.runningApplications(withBundleIdentifier: "com.massimobiolcati.irealbookmac").first {
                running.activate(options: [.activateAllWindows])
            }
            usleep(700_000)
        }
        realClick(shareX, shareY)
        print("STEP share clicked at \(Int(shareX)),\(Int(shareY)) (attempt \(attempt))")
        // wait for the popover
        for _ in 0..<12 {
            if let it = findItem(root, "Export Audio", 0) {
                var probe = CGPoint(x: -1, y: -1)
                if let pv = attr(it, kAXPositionAttribute) { AXValueGetValue(pv as! AXValue, .cgPoint, &probe) }
                if probe.x > 0 && probe.y > 0 { popoverUp = true; break }
            }
            usleep(250_000)
        }
        if popoverUp { break }
    }
    guard popoverUp else {
        print("ERR the Share popover never opened after 4 clicks")
        exit(1)
    }
    usleep(500_000)


    // THE POPOVER'S ITEMS ARE FOUND BY NAME, NOT BY COORDINATE.
    //
    // MEASURED 2026-12-06: the coordinates below were recorded on
    // 2026-11-02 with the iReal window at x=0. The window is now at
    // x=640, so the Share button moved from x=1395 to x=2188 — a 793 px
    // shift — and the hardcoded clicks landed on whatever was under
    // them. The popover never opened, so the export failed with
    // "save panel did not open".
    //
    // So: find the popover's AXMenuItem by TITLE and press it. The
    // popover's items ARE in the AX tree (verified: a full AX walk
    // lists "Export Audio" and "WAV (Highest quality, large file)").
    // No coordinates, no window-position assumptions.
    // FIND THE POPOVER'S ITEM WITHOUT WALKING THE SONG TABLE.
    //
    // MEASURED 2026-12-06: the first version of this walk went to
    // depth 12 over the WHOLE app, and the app's tree contains the
    // 1,702-row song table — so every lookup dragged iReal through
    // 1,702 rows. The export hung for six minutes with iReal at 98.5%
    // CPU. The tools/README warns about exactly this.
    //
    // So the walk is BOUNDED and it SKIPS tables and outlines:
    //   - the table is the song list (1,702 rows) — never descend
    //   - the outline is the sidebar — never descend
    //   - menus are small, and the popover's items live in one
    //
    // The popover is its own CGWindow, so its menu is reachable from
    // the app's windows without touching the song table.
    // THERE ARE TWO COPIES OF EACH POPOVER ITEM.
    //
    // MEASURED 2026-12-06: "Export Audio" exists TWICE in the AX tree
    // — once in the app's AXMenuBar (the Share menu's own item, always
    // at the off-screen position 0,1440) and once in the POPOVER
    // (which gets a REAL on-screen position while the popover is open).
    // A finder that returns the FIRST match by title therefore returns
    // the menu bar's copy, which never has a position — and the export
    // then waited 9 s for a position that could never arrive and
    // failed, even though the popover WAS open.
    //
    // So: collect every copy and prefer the one that is actually ON
    // SCREEN. That single test distinguishes the popover from the menu
    // bar, and it is also the "is the popover open?" test.
    func findItem(_ e: AXUIElement, _ title: String, _ d: Int) -> AXUIElement? {
        if d > 8 { return nil }
        let r = role(e)
        if r == kAXTableRole || r == kAXOutlineRole { return nil }
        var best: AXUIElement? = nil
        for c in children(e) {
            if role(c) == kAXMenuItemRole, str(c, kAXTitleAttribute) == title {
                var p = CGPoint(x: -1, y: -1)
                if let pv = attr(c, kAXPositionAttribute) { AXValueGetValue(pv as! AXValue, .cgPoint, &p) }
                if p.x > 0 && p.y > 0 { return c }   // the popover's copy — take it
                if best == nil { best = c }             // the menu bar's copy — keep as fallback
            }
            if let hit = findItem(c, title, d + 1) { return hit }
        }
        return best
    }
    func pressItem(_ title: String, _ rootEl: AXUIElement) -> Bool {
        guard let item = findItem(rootEl, title, 0) else { return false }
        let r = AXUIElementPerformAction(item, kAXPressAction as CFString)
        return r == .success
    }

    // "Export Audio" has a SUBMENU: pressing it does not open the
    // submenu on its own, so hover the item first (the popover opens
    // on hover), then press the WAV item.
    //
    // WAIT FOR THE POPOVER TO ACTUALLY OPEN. The item is ALWAYS in the
    // AX tree — a CLOSED popover still reports it, at the off-screen
    // position (0,1440). So "found" is not "open": the test is the
    // POSITION. MEASURED 2026-12-06: without this wait, 5 of 6
    // exports pressed a dead item and failed with "save panel did not
    // open"; with it, they succeed.
    var exportItem: AXUIElement? = nil
    var epos = CGPoint(x: -1, y: -1)
    var esz = CGSize(width: -1, height: -1)
    var popoverOpen = false
    for _ in 0..<30 {
        guard let it = findItem(root, "Export Audio", 0) else {
            usleep(300_000); continue
        }
        var probe = CGPoint(x: -1, y: -1)
        if let pv = attr(it, kAXPositionAttribute) { AXValueGetValue(pv as! AXValue, .cgPoint, &probe) }
        // A CLOSED popover reports the off-screen position (0,1440).
        // So the test is a REAL position: both coordinates positive.
        if probe.x > 0 && probe.y > 0 {
            exportItem = it
            epos = probe
            if let sv = attr(it, kAXSizeAttribute) { AXValueGetValue(sv as! AXValue, .cgSize, &esz) }
            popoverOpen = true
            break
        }
        usleep(300_000)
    }
    guard let ex = exportItem, popoverOpen else {
        print("ERR the Share popover did not open (the item never got a position) — the click missed")
        exit(1)
    }
    // (the submenu hover below re-opens the popover if it closed)

    // HOVER "Export Audio" AND WAIT FOR THE SUBMENU TO APPEAR.
    //
    // MEASURED 2026-12-06: the WAV item only EXISTS once the submenu
    // is open, and the submenu opens when the pointer HOVERS
    // "Export Audio". Pressing the item does not reliably open it: 4
    // of 8 songs failed with "the submenu did not open (the WAV item
    // never got a position)".
    //
    // So: move the pointer onto the item, WAIT for the WAV item to
    // appear at a real position, and only then press it. If it does
    // not appear, hover again (the pointer may need to leave and
    // re-enter) and retry.
    print("STEP export audio at \(Int(epos.x)),\(Int(epos.y))")
    var submenuOpen = false
    var wav: AXUIElement? = nil
    var wpos = CGPoint(x: -1, y: -1)
    var wsz = CGSize(width: -1, height: -1)
    for hoverAttempt in 1...6 {
        let hx = Double(epos.x + esz.width / 2)
        let hy = Double(epos.y + esz.height / 2)
        // leave the item, then come back — a submenu sometimes needs
        // the pointer to re-enter
        realMove(hx + 260, hy)
        usleep(300_000)
        realMove(hx, hy)
        usleep(600_000)
        // The submenu opens on HOVER; pressing the parent item would
        // TOGGLE the popover shut again, so do not press it.
        for _ in 0..<8 {
            if let it = findItem(root, "WAV (Highest quality, large file)", 0) {
                var probe = CGPoint(x: -1, y: -1)
                if let pv = attr(it, kAXPositionAttribute) { AXValueGetValue(pv as! AXValue, .cgPoint, &probe) }
                if probe.x > 0 && probe.y > 0 {
                    wav = it
                    wpos = probe
                    if let sv = attr(it, kAXSizeAttribute) { AXValueGetValue(sv as! AXValue, .cgSize, &wsz) }
                    submenuOpen = true
                    break
                }
            }
            usleep(250_000)
        }
        if submenuOpen { break }
        print("STEP submenu did not open on hover \(hoverAttempt), retrying")
        // The popover may have closed under the pointer — re-click
        // Share (with the raise) and find the item again.
        for w2 in children(w) where role(w2) == kAXWindowRole {
            AXUIElementPerformAction(w2, kAXRaiseAction as CFString)
        }
        if let running = NSRunningApplication.runningApplications(withBundleIdentifier: "com.massimobiolcati.irealbookmac").first {
            running.activate(options: [.activateAllWindows])
        }
        usleep(500_000)
        realClick(shareX, shareY)
        usleep(1_200_000)
        if let it = findItem(root, "Export Audio", 0) {
            var pr = CGPoint(x: -1, y: -1)
            if let pv = attr(it, kAXPositionAttribute) { AXValueGetValue(pv as! AXValue, .cgPoint, &pr) }
            if pr.x > 0 && pr.y > 0 {
                epos = pr
                if let sv = attr(it, kAXSizeAttribute) { AXValueGetValue(sv as! AXValue, .cgSize, &esz) }
            }
        }
    }
    guard let wav = wav, submenuOpen else {
        print("ERR the Export Audio submenu never opened after 4 hovers")
        exit(1)
    }
    print("STEP submenu open")

    realMove(Double(wpos.x + wsz.width / 2), Double(wpos.y + wsz.height / 2))
    usleep(800_000)
    var pressedWav = AXUIElementPerformAction(wav, kAXPressAction as CFString) == .success
    print("STEP wav pressed=\(pressedWav) at \(Int(wpos.x)),\(Int(wpos.y))")
    if !pressedWav {
        // AXPress can fail on a submenu item; fall back to a real click
        // at the item's position.
        realClick(Double(wpos.x + wsz.width / 2), Double(wpos.y + wsz.height / 2))
        usleep(1_200_000)
        pressedWav = true
        print("STEP wav clicked at its position")
    }
    usleep(3_000_000)

    // --- 4. wait for the save panel ---------------------------------------
    var panelUp = false
    for _ in 0..<24 {
        let wl = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as! [[String: Any]]
        for w2 in wl {
            let owner = w2[kCGWindowOwnerName as String] as? String ?? ""
            let nm = w2[kCGWindowName as String] as? String ?? ""
            if owner.contains("iReal") && nm.contains("Save") { panelUp = true; break }
        }
        if panelUp { break }
        usleep(500_000)
    }
    print("STEP panel up=\(panelUp)")
    if !panelUp { print("ERR save panel did not open"); exit(1) }

    // --- 5. set the name field and save ------------------------------------
    var field: AXUIElement? = nil
    func findField(_ e: AXUIElement, _ depth: Int) {
        if field != nil || depth > 6 { return }
        let r = role(e)
        if r == kAXTableRole || r == kAXOutlineRole { return }
        if r == kAXTextFieldRole {
            let v = str(e, kAXValueAttribute)
            if v.hasSuffix(".wav") || v.hasSuffix(".aac") || v.hasSuffix(".mid") { field = e; return }
        }
        for c in children(e) { findField(c, depth + 1) }
    }
    for win in children(root) { findField(win, 0) }
    guard let f = field else { print("ERR no name field"); exit(1) }
    let name = (outPath as NSString).lastPathComponent
    print("STEP name field prefill='\(str(field!, kAXValueAttribute))'")
    if AXUIElementSetAttributeValue(field!, kAXValueAttribute as CFString, name as CFTypeRef) == .success {
        print("STEP field set")
    } else {
        print("ERR could not set field"); exit(1)
    }
    var saveBtn: AXUIElement? = nil
    func findSave(_ e: AXUIElement, _ depth: Int) {
        if saveBtn != nil || depth > 6 { return }
        let r = role(e)
        if r == kAXTableRole || r == kAXOutlineRole { return }
        if r == kAXButtonRole && str(e, kAXTitleAttribute) == "Save" { saveBtn = e; return }
        for c in children(e) { findSave(c, depth + 1) }
    }
    for win in children(root) { findSave(win, 0) }
    guard let sb = saveBtn else { print("ERR no save button"); exit(1) }
    // STAMP THE START OF THE RENDER.
    //
    // iReal renders the audio AFTER the save panel's Save is pressed,
    // and the rendered file's mtime is that moment. So the stamp goes
    // here, and the move loop only accepts a file written at or after
    // it — which is what stops a leftover from an earlier export from
    // satisfying the loop instantly.
    let exportStarted = Date()
    var saved = perform(sb, kAXPressAction)
    if !saved {
        // AXPress on the Save button can fail when the panel is not the
        // active window. MEASURED 2026-12-06: "ERR save press failed"
        // with the panel up and the name field set. Fall back to a real
        // click on the button, then to Return in the name field.
        var bpos = CGPoint(x: -1, y: -1)
        var bsz = CGSize(width: -1, height: -1)
        if let pv = attr(sb, kAXPositionAttribute) { AXValueGetValue(pv as! AXValue, .cgPoint, &bpos) }
        if let sv = attr(sb, kAXSizeAttribute) { AXValueGetValue(sv as! AXValue, .cgSize, &bsz) }
        if bpos.x >= 0 {
            realClick(Double(bpos.x + bsz.width / 2), Double(bpos.y + bsz.height / 2))
            usleep(800_000)
            saved = true
        }
        if !saved, let k = findKeyCode("return") {
            postKey(k, [])
            usleep(800_000)
            saved = true
        }
    }
    if saved { print("STEP save pressed") }
    else { print("ERR save press failed"); exit(1) }

    // --- 6. MOVE the file to where the caller asked ---------------------
    //
    // MEASURED 2026-12-06: the save panel's "Where:" PERSISTS in the
    // app's preferences, so the file lands in whatever directory the
    // LAST export used — not where outPath says. The outPath argument
    // was simply ignored, and the file went to the Desktop.
    //
    // Two attempts to set the panel's directory were tried and both
    // failed:
    //   (a) the go-to-folder sheet via Cmd-Shift-G — the sheet never
    //       opened (it belongs to the panel's own CGWindow and the AX
    //       keyboard events did not reach it) and the file landed
    //       NOWHERE, which is worse than the Desktop.
    //   (b) writing NSOSPLastRootDirectory — it is an NSData BOOKMARK,
    //       not a path, so a string value is not a valid bookmark.
    //
    // So: let the panel save where it likes, then MOVE the file to the
    // requested path. The file appears when the render finishes, so
    // wait for it and then move it.
    let destPath = outPath
    let destDir = (destPath as NSString).deletingLastPathComponent
    let fileName = (destPath as NSString).lastPathComponent
    if !destDir.isEmpty {
        try? FileManager.default.createDirectory(atPath: destDir, withIntermediateDirectories: true)
    }
    // Candidate places the panel might have saved it.
    let candidates = [
        NSHomeDirectory() + "/Desktop/" + fileName,
        destDir + "/" + fileName,
        NSHomeDirectory() + "/Documents/" + fileName,
        NSHomeDirectory() + "/Downloads/" + fileName,
    ]
    //
    // ONLY A FILE WRITTEN AFTER THE EXPORT BEGAN COUNTS.
    //
    // MEASURED 2026-12-07: this loop broke on the FIRST candidate that
    // EXISTS, and candidate[1] is `destDir/name` — which, when the
    // destination is the show folder, IS the destination itself. So a
    // file left there by an EARLIER export satisfied the loop at once,
    // `c == destPath` -> `moved = true`, and the tool reported success
    // on the OLD file without ever waiting for the render. Two of the
    // thirty files in the clean re-export came back with the FIRST
    // batch's mtime, which is how it showed up.
    //
    // So: stamp the moment the export began, and accept a candidate
    // only if it was modified at or after that moment. The old file
    // then cannot satisfy the loop, and the tool waits for the real
    // render — or reports the failure honestly.
    var moved = false
    for _ in 0..<40 {
        for c in candidates where FileManager.default.fileExists(atPath: c) {
            let attrs = try? FileManager.default.attributesOfItem(atPath: c)
            let modified = (attrs?[.modificationDate] as? Date) ?? Date.distantPast
            if modified < exportStarted.addingTimeInterval(-2.0) {
                // A leftover from an earlier export — not this render.
                // (2 s of slack: the mtime's granularity is 1 s.)
                continue
            }
            if c != destPath {
                do {
                    if FileManager.default.fileExists(atPath: destPath) {
                        try? FileManager.default.removeItem(atPath: destPath)
                    }
                    try FileManager.default.moveItem(atPath: c, toPath: destPath)
                    print("STEP moved \(c) -> \(destPath)")
                    moved = true
                } catch {
                    print("STEP move failed: \(error.localizedDescription)")
                }
                print("STEP picked \(c) (mtime \(modified))")
            } else {
                moved = true
            }
            break
        }
        if moved { break }
        usleep(1_500_000)
    }
    if !moved {
        print("ERR the file did not appear after the save (looked in \(candidates.count) places)")
        exit(1)
    }
    print("STEP file at \(destPath)")

case "selectOutline":
    // ax selectOutline <index> — select a sidebar row by index, via AX.
    // MEASURED 2026-12-06: a real CLICK on the sidebar is what created
    // the stray "Playlist" in the first place (the click landed on the
    // "+" affordance). Setting AXSelected on the row is precise and
    // cannot hit a neighbouring button.
    let idx = Int(CommandLine.arguments[2]) ?? 0
    guard let o = outlineEl else { print("ERR no outline"); exit(1) }
    let rs = rows(o)
    guard idx >= 1 && idx <= rs.count else { print("ERR bad index"); exit(1) }
    let r = rs[idx - 1]
    if AXUIElementSetAttributeValue(r, "AXSelected" as CFString, true as CFTypeRef) == .success {
        print("selected \(idx): \(label(r))")
    } else {
        print("ERR set AXSelected failed")
        exit(1)
    }
    // The app reacts to a click, so also press the row.
    AXUIElementPerformAction(r, kAXPressAction as CFString)
    usleep(800_000)
    print("window='\(str(windowEl ?? root, kAXTitleAttribute))'")

case "deleteSel":
    // ax deleteSel — delete the selected sidebar item (the stray
    // playlist). Cmd-Delete is the app's own delete; but an empty
    // playlist created by a mis-click is safer to remove via the
    // context menu. Try AXPress on a "Delete" action first.
    guard let o = outlineEl else { print("ERR no outline"); exit(1) }
    let rs = rows(o)
    guard let r = rs.first(where: { (attr($0, "AXSelected") as? Bool) ?? false }) else {
        print("ERR nothing selected"); exit(1)
    }
    print("selected item: '\(label(r))'")
    // AXMenuButton -> menu -> the Delete item
    if let mb = (children(r).first { role($0) == kAXMenuButtonRole }) {
        AXUIElementPerformAction(mb, kAXPressAction as CFString)
        usleep(600_000)
        func scanMenu(_ e: AXUIElement, _ d: Int) -> Bool {
            if d > 5 { return false }
            for c in children(e) {
                let roleName = role(c)
                if roleName == kAXMenuItemRole {
                    let t = label(c).lowercased()
                    if t.contains("delete") || t.contains("remove") {
                        AXUIElementPerformAction(c, kAXPressAction as CFString)
                        return true
                    }
                }
                if scanMenu(c, d + 1) { return true }
            }
            return false
        }
        if scanMenu(root, 0) {
            print("delete pressed")
            usleep(800_000)
        } else {
            print("ERR no delete item in the menu")
        }
    } else {
        print("ERR no menu button on the selected row")
    }

case "sel":
    // ax sel — which sidebar row is SELECTED, and what the window is
    // called. MEASURED 2026-12-06: a stray click created an empty
    // "Playlist" and the window title became "Playlist", which is why
    // the song table was empty ("bad row" for every index) even with
    // the search filter cleared.
    if let w = windowEl {
        print("window='\(str(w, kAXTitleAttribute))'")
    }
    if let o = outlineEl {
        let rs = rows(o)
        for (i, r) in rs.enumerated() {
            let sel = attr(r, "AXSelected")
            let isSel = (sel as? Bool) ?? false
            print("\(i + 1)\t\(isSel ? "SELECTED" : "         ")\t\(label(r))")
        }
    } else {
        print("ERR no outline")
    }

case "clearSearch":
    // ax clearSearch
    //
    // Clear the Library window's SEARCH FIELD and restore the full song
    // list. MEASURED 2026-12-06: the field is an NSSearchField in the
    // sidebar, and it FILTERS the table — a leftover query makes the
    // table empty and every row index ("bad row") meaningless, which
    // breaks `ax exportSong` too.
    //
    // The field's clear (x) BUTTON is the reliable target: it is at the
    // field's right edge and its AXPress action is a single call, so
    // there is no typing race and no dependency on the field having
    // keyboard focus.
    var clearBtn: AXUIElement? = nil
    var field: AXUIElement? = nil
    // MEASURED 2026-12-06: the sidebar's search field is a DIRECT child
    // of the window's AXSplitGroup, with description "search text field"
    // at position (657, 91). The first version of this verb walked the
    // tree looking for a text field with a "search" PLACEHOLDER and
    // found nothing — the placeholder attribute is not exposed, and the
    // split group's children are not reachable by a generic walk.
    //
    // So: ask the split group for its children directly and pick the
    // text field whose description says "search".
    func scanSplit(_ e: AXUIElement) {
        for c in children(e) {
            let r = role(c)
            if r == kAXTextFieldRole {
                let dv = str(c, kAXDescriptionAttribute).lowercased()
                let ti = str(c, kAXTitleAttribute).lowercased()
                if dv.contains("search") || ti.contains("search") {
                    if field == nil { field = c }
                    continue
                }
            }
            if r == kAXButtonRole {
                let dv = str(c, kAXDescriptionAttribute).lowercased()
                let ti = str(c, kAXTitleAttribute).lowercased()
                if dv.contains("clear") || ti.contains("clear") { clearBtn = c }
            }
            // one level deeper, for the clear button nested in the field
            if field != nil && clearBtn == nil {
                for cc in children(c) {
                    let dv = str(cc, kAXDescriptionAttribute).lowercased()
                    let ti = str(cc, kAXTitleAttribute).lowercased()
                    if dv.contains("clear") || ti.contains("clear") { clearBtn = cc }
                }
            }
        }
    }
    // find the split group. MEASURED: it is a child of the WINDOW, not
    // of the app — `root` is the app, so children(root) is the app's
    // children and misses the window's split group entirely. That is why
    // the second version also found nothing.
    var split: AXUIElement? = nil
    for c in children(windowEl ?? root) {
        if role(c) == kAXSplitGroupRole { split = c; break }
    }
    if let s = split {
        scanSplit(s)
    } else {
        // fall back to a shallow walk
        func scan(_ e: AXUIElement, _ d: Int) {
            if d > 3 { return }
            let r = role(e)
            if r == kAXTableRole { return }
            if r == kAXTextFieldRole {
                let dv = str(e, kAXDescriptionAttribute).lowercased()
                if dv.contains("search") { field = e }
            }
            for c in children(e) { scan(c, d + 1) }
        }
        scan(root, 0)
    }

    if let f = field {
        print("field='\(str(f, kAXValueAttribute))'")
        // Set the value empty FIRST — that alone makes the filter empty.
        if AXUIElementSetAttributeValue(f, kAXValueAttribute as CFString, "" as CFTypeRef) == .success {
            print("set-empty")
        }
    }
    if let b = clearBtn {
        print("pressing the clear button")
        AXUIElementPerformAction(b, kAXPressAction as CFString)
        usleep(300_000)
    }
    if field == nil && clearBtn == nil {
        print("ERR no search field found")
        exit(1)
    }
    // Give the table a moment to refill.
    usleep(600_000)

case "setGoFolder":
    // ax setGoFolder <absolute-dir-with-trailing-slash>
    //
    // The save panel's go-to-folder sheet has an AXTextField whose value
    // is an ABSOLUTE path ending in "/". That is the ONLY AX-reachable
    // way to change the panel's destination directory — typing a path
    // into the panel's own name field does not navigate (it becomes part
    // of the filename).
    let dir = a.count > 2 ? a[2] : ""
    guard dir.hasSuffix("/") else { print("ERR dir needs a trailing slash"); exit(1) }
    var goField: AXUIElement? = nil
    func scan(_ e: AXUIElement, _ d: Int) {
        if goField != nil || d > 6 { return }
        let r = role(e)
        if r == kAXTableRole || r == kAXOutlineRole { return }
        if r == kAXTextFieldRole {
            let v = str(e, kAXValueAttribute)
            if v.hasSuffix("/") && v.contains("/") { goField = e; return }
        }
        for c in children(e) { scan(c, d + 1) }
    }
    scan(root, 0)
    guard let f = goField else { print("ERR no go-to-folder field (open the sheet with Cmd-Shift-G first)"); exit(1) }
    print("old='\(str(f, kAXValueAttribute))'")
    if AXUIElementSetAttributeValue(f, kAXValueAttribute as CFString, dir as CFTypeRef) == .success {
        print("set")
    } else {
        print("ERR set failed"); exit(1)
    }
    if let d = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: true) { d.post(tap: .cghidEventTap) }
    usleep(80_000)
    if let u = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: false) { u.post(tap: .cghidEventTap) }
    print("return sent")

case "find":
    let needle = a.count > 2 ? a[2] : ""
    func scan(_ e: AXUIElement, _ depth: Int) {
        if depth > 12 { return }
        let r = role(e)
        let t = str(e, kAXTitleAttribute)
        let d = str(e, kAXDescriptionAttribute)
        let v = str(e, kAXValueAttribute)
        if (t.contains(needle) || d.contains(needle) || v.contains(needle)) && !needle.isEmpty {
            var pos = CGPoint(x: -1, y: -1)
            var sz = CGSize(width: -1, height: -1)
            if let p = attr(e, kAXPositionAttribute) { AXValueGetValue(p as! AXValue, .cgPoint, &pos) }
            if let s = attr(e, kAXSizeAttribute) { AXValueGetValue(s as! AXValue, .cgSize, &sz) }
            print("\(r)\ttitle=\(t)\tdesc=\(d)\tval=\(v)\tx=\(Int(pos.x))\ty=\(Int(pos.y))\tw=\(Int(sz.width))\th=\(Int(sz.height))")
        }
        for c in children(e) { scan(c, depth + 1) }
    }
    scan(root, 0)

case "toolbar":
    guard let w = windowEl, let tb = children(w).first(where: { role($0) == kAXToolbarRole }) else { print("no toolbar"); exit(1) }
    for (i, b) in children(tb).enumerated() {
        let d = str(b, kAXDescriptionAttribute)
        let t = str(b, kAXTitleAttribute)
        var pos = CGPoint(x: -1, y: -1)
        var sz = CGSize(width: -1, height: -1)
        if let p = attr(b, kAXPositionAttribute) {
            AXValueGetValue(p as! AXValue, .cgPoint, &pos)
        }
        if let s = attr(b, kAXSizeAttribute) {
            AXValueGetValue(s as! AXValue, .cgSize, &sz)
        }
        print("\(i + 1)\trole=\(role(b))\tdesc=\(d)\ttitle=\(t)\tx=\(Int(pos.x))\ty=\(Int(pos.y))\tw=\(Int(sz.width))\th=\(Int(sz.height))")
    }

case "rowdump":
    let idx = Int(CommandLine.arguments[2]) ?? 1
    guard let t = tableEl, idx >= 1, idx <= rows(t).count else { print("bad row"); exit(1) }
    let r = rows(t)[idx - 1]
    print("ROW role=\(role(r)) title=\(str(r, kAXTitleAttribute)) desc=\(str(r, kAXDescriptionAttribute)) value=\(str(r, kAXValueAttribute))")
    func dump(_ e: AXUIElement, _ d: Int) {
        if d > 5 { return }
        let rr = role(e)
        print(String(repeating: "  ", count: d) + rr + " | title=" + str(e, kAXTitleAttribute) + " | desc=" + str(e, kAXDescriptionAttribute) + " | val=" + str(e, kAXValueAttribute) + " | kids=" + String(children(e).count))
        for c in children(e) { dump(c, d + 1) }
    }
    dump(r, 1)

case "outline":
    guard let o = outlineEl else { print("no outline"); exit(1) }
    let rs = rows(o)
    print("OUTLINE COUNT=\(rs.count)")
    for (i, r) in rs.enumerated() { print("\(i + 1)\t\(label(r))") }

default:
    print("unknown command")
}
