// twin-hotkeys.swift — global keyboard shortcuts for the MIDI Evolver / Synesthesia.
//
// Works in ANY app — Synesthesia in front, behind, minimized, or not running at all:
// the hotkey is caught by macOS (Carbon RegisterEventHotKey, no Accessibility permission,
// no focus change) and fires GET http://127.0.0.1:8765/api/do?… on the evolver service,
// which sends the CCs to Synesthesia over the IAC loopback.
//
//   ⌃⌥1..4   moods: Calm · Flow · Restless · Storm
//   ⌃⌥5 ⌃⌥M  Meditate (preset 5)          ⌃⌥B  Bypass toggle
//   ⌃⌥X      random glitch                 ⌃⌥G  glitch: snap
//   ⌃⌥R      randomize                     ⌃⌥C  recenter
//   ⌃⌥E      reseed
//
//   ⌃⌥⌘1..4  LIVE performance cues (twin-tools /api/do?cue=<id>): evolver look + glitches +
//            Synesthesia scene/preset recall in one keypress — Ink Bloom · Ghost Lines ·
//            Bass Tunnel · Meditate  (defined in ~/.kai/presets/live-cues.json)
//
// Same URLs the iOS Shortcuts app uses ("Get Contents of URL" → http://<mac>:8765/api/do?preset=3).
//
//   ⌃⌥⇧1..9  toggle enable of the twin's persistent workers (twin-tools, first 9 by name):
//            chart-watcher · daily-content · daily-pipeline · dashboard-tasks · gumroad-sync ·
//            log-rotate · marketplace-hourly · midi-evolver · mj-watcher … → GET :8766/api/do?toggle=<id>
//
// usage: twin-hotkeys [--base http://127.0.0.1:8765] [--tools http://127.0.0.1:8766] [--list]
import AppKit
import Carbon.HIToolbox
import Foundation

var base = "http://127.0.0.1:8765"
var toolsBase = "http://127.0.0.1:8766"
let argv = CommandLine.arguments
if let i = argv.firstIndex(of: "--base"), i + 1 < argv.count { base = argv[i + 1].trimmingCharacters(in: CharacterSet(charactersIn: "/")) }
if let i = argv.firstIndex(of: "--tools"), i + 1 < argv.count { toolsBase = argv[i + 1].trimmingCharacters(in: CharacterSet(charactersIn: "/")) }
let kinds = ["snap", "jump", "stutter", "chop", "flicker", "invert", "shuffle", "crush"]

struct Hot { let key: Int; let mods: Int; let path: String; let label: String }
let ctrlOpt = controlKey | optionKey
let ctrlOptShift = controlKey | optionKey | shiftKey
let ctrlOptCmd = controlKey | optionKey | cmdKey
let cues = [("ink-bloom", "LIVE — Ink Bloom"), ("ghost-lines", "LIVE — Ghost Lines"),
            ("bass-tunnel", "LIVE — Bass Tunnel"), ("meditate", "Meditate")]
let digitKeys = [kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9]

var hots: [Hot] = [
    Hot(key: kVK_ANSI_1, mods: ctrlOpt, path: "preset=1", label: "⌃⌥1 Calm"),
    Hot(key: kVK_ANSI_2, mods: ctrlOpt, path: "preset=2", label: "⌃⌥2 Flow"),
    Hot(key: kVK_ANSI_3, mods: ctrlOpt, path: "preset=3", label: "⌃⌥3 Restless"),
    Hot(key: kVK_ANSI_4, mods: ctrlOpt, path: "preset=4", label: "⌃⌥4 Storm"),
    Hot(key: kVK_ANSI_5, mods: ctrlOpt, path: "preset=5", label: "⌃⌥5 Meditate"),
    Hot(key: kVK_ANSI_M, mods: ctrlOpt, path: "preset=5", label: "⌃⌥M Meditate"),
    Hot(key: kVK_ANSI_B, mods: ctrlOpt, path: "bypass=toggle", label: "⌃⌥B Bypass toggle"),
    Hot(key: kVK_ANSI_X, mods: ctrlOpt, path: "glitch=random", label: "⌃⌥X random glitch"),
    Hot(key: kVK_ANSI_G, mods: ctrlOpt, path: "glitch=snap", label: "⌃⌥G glitch snap"),
    Hot(key: kVK_ANSI_R, mods: ctrlOpt, path: "randomize=1", label: "⌃⌥R Randomize"),
    Hot(key: kVK_ANSI_C, mods: ctrlOpt, path: "center=1", label: "⌃⌥C Recenter"),
    Hot(key: kVK_ANSI_E, mods: ctrlOpt, path: "reseed=1", label: "⌃⌥E Reseed"),
]

if argv.contains("--list") {
    for h in hots { print(h.label) }
    print("⌃⌥⇧1..9  toggle the twin's workers (twin-tools, first 9): " + toolsBase + "/api/tools")
    print("⌃⌥⌘1..4  LIVE cues (evolver + Synesthesia preset): " + toolsBase + "/api/do?cue=<id>")
    exit(0)
}

// fetch the twin's worker tools (twin-tools service) → register ⌃⌥⇧1..9 as toggle-enable hotkeys
func fetchTools() -> [(id: String, name: String)] {
    guard let url = URL(string: toolsBase + "/api/tools") else { return [] }
    var out: [(String, String)] = []
    let sem = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: url) { data, _, _ in
        if let data = data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let arr = j["tools"] as? [[String: Any]] {
            for t in arr.prefix(9) {
                if let id = t["id"] as? String { out.append((id, (t["name"] as? String) ?? id)) }
            }
        }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 2.0)
    return out
}
let toolList = fetchTools()
for (i, t) in toolList.enumerated() {
    hots.append(Hot(key: digitKeys[i], mods: ctrlOptShift, path: "TOOLS:toggle=" + t.id, label: "⌃⌥⇧\(i + 1) toggle \(t.name)"))
}
for (i, c) in cues.enumerated() {
    hots.append(Hot(key: digitKeys[i], mods: ctrlOptCmd, path: "TOOLS:cue=" + c.0, label: "⌃⌥⌘\(i + 1) cue \(c.1)"))
}

func stamp() -> String {
    let f = DateFormatter(); f.dateFormat = "HH:mm:ss"; return f.string(from: Date())
}
func log(_ s: String) {
    FileHandle.standardOutput.write((stamp() + " " + s + "\n").data(using: .utf8)!)
}

var table: [UInt32: String] = [:]
var lastFired: [String: Date] = [:]

func fire(_ idx: UInt32, path: String) {
    // the random-glitch slot picks its kind at press time
    var full: String
    if path.hasPrefix("TOOLS:") {
        full = toolsBase + "/api/do?" + String(path.dropFirst("TOOLS:".count))
    } else {
        var q = path
        if q == "glitch=random" { q = "glitch=" + kinds.randomElement()! }
        full = base + "/api/do?" + q
    }
    if let t = lastFired[full], Date().timeIntervalSince(t) < 0.15 { return }   // debounce key repeat
    lastFired[full] = Date()
    guard let url = URL(string: full) else { return }
    URLSession.shared.dataTask(with: url) { data, _, err in
        if let err = err { log("\(path) → error: \(err.localizedDescription)") }
        else { log("\(path) → ok") }
    }.resume()
}

// Carbon hotkeys: global, no permission prompt, work with Synesthesia frontmost or hidden.
var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
InstallEventHandler(GetApplicationEventTarget(), { (_, event, _) -> OSStatus in
    var hkID = EventHotKeyID()
    GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                      MemoryLayout<EventHotKeyID>.size, nil, &hkID)
    if let q = table[hkID.id] { fire(hkID.id, path: q) }
    return noErr
}, 1, &spec, nil, nil)

var registered = 0
for (i, h) in hots.enumerated() {
    var ref: EventHotKeyRef?
    let id = EventHotKeyID(signature: OSType(0x54574E48), id: UInt32(i))     // 'TWNH'
    let st = RegisterEventHotKey(UInt32(h.key), UInt32(h.mods), id, GetApplicationEventTarget(), 0, &ref)
    if st == noErr {
        table[UInt32(i)] = h.path
        registered += 1
        log("registered \(h.label)")
    } else {
        log("FAILED to register \(h.label) (osstatus \(st))")
    }
}
log("twin-hotkeys ready: \(registered)/\(hots.count) hotkeys → \(base)/api/do · tools \(toolList.count) → \(toolsBase)")

// accessory app: no dock icon, no window, never takes focus — the run loop dispatches the Carbon hotkey events
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
app.run()
