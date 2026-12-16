// tools/qr.swift — a QR code as a PNG, with no dependency to install.
//
//   swift tools/qr.swift <text-or-url> <out.png> --scale N --quiet N
//
// WHY THIS EXISTS
//
// The phone has to reach the machine over the LAN, so the QR has to
// carry an address the phone can actually open — the LAN address, not
// localhost. This is the same generator CoreImage ships with, so there
// is nothing to install and nothing that can rot.
//
// WHAT IT WRITES
//
// A PNG, written atomically: a half-written PNG that a phone scans
// mid-write is a QR code that does not scan.

import Foundation
import CoreImage
import CoreImage.CIFilterBuiltins
import AppKit

let TAG = "qr"

func fail(_ message: String) -> Never {
    let line = "[" + TAG + "] " + message + "\n"
    FileHandle.standardError.write(line.data(using: .utf8)!)
    exit(1)
}

// The argument at a position, or nothing.
func arg(_ args: [String], _ index: Int) -> String {
    if index < 0 || index >= args.count { return "" }
    return args[index]
}

let args = Array(CommandLine.arguments.dropFirst())
if args.count < 2 {
    fail("usage: swift tools/qr.swift <text-or-url> <out.png> --scale N --quiet N")
}

let text = args[0]
let outPath = args[1]
var scale = 12
var quiet = 4

// The option walk. A plain loop rather than a switch, because the
// flags are simple and this keeps the parse obvious.
var i = 2
while i < args.count {
    let flag = arg(args, i)
    let next = arg(args, i + 1)
    if flag == "--scale" {
        guard let n = Int(next), n > 0 else { fail("--scale needs a positive number") }
        scale = n
        i += 2
    } else if flag == "--quiet" {
        guard let n = Int(next), n >= 0 else { fail("--quiet needs a number") }
        quiet = n
        i += 2
    } else {
        fail("unknown option: " + flag)
    }
}

if text.isEmpty {
    fail("the text to encode is empty")
}

// The filter itself. CoreImage picks the smallest QR version that
// fits the text, so there is no version to choose. The scale is what
// makes the modules big enough for a phone camera from across a room.
let filter = CIFilter.qrCodeGenerator()
filter.message = Data(text.utf8)
filter.correctionLevel = "M"

guard let qr = filter.outputImage else {
    fail("CoreImage could not encode the text")
}

let scaleF = CGFloat(scale)
let scaled = qr.transformed(by: CGAffineTransform(scaleX: scaleF, y: scaleF))

// The quiet zone: a border of background around the code, so the
// camera can find the edges. Four modules is the standard.
let quietF = CGFloat(quiet * scale)
let canvas = CGRect(x: -quietF, y: -quietF,
                    width: scaled.extent.width + quietF * 2,
                    height: scaled.extent.height + quietF * 2)

let context = CIContext(options: [CIContextOption.useSoftwareRenderer: false])
guard let composed = context.createCGImage(scaled, from: canvas) else {
    fail("the QR image could not be rendered")
}

let rep = NSBitmapImageRep(cgImage: composed)
guard let png = rep.representation(using: .png, properties: [:]) else {
    fail("the PNG could not be encoded")
}

// Write it atomically, so a scan never sees half a file.
//
// The temporary name is built from the absolute path, so the folder
// always exists: a relative path with a leading dot in the FILE name
// resolves against the wrong parent and the write fails with
// "the folder does not exist".
let url = URL(fileURLWithPath: outPath).standardizedFileURL
let tmp = url.deletingLastPathComponent()
    .appendingPathComponent(url.lastPathComponent + ".tmp")
do {
    try png.write(to: tmp, options: .atomic)
    if FileManager.default.fileExists(atPath: url.path) {
        try FileManager.default.removeItem(at: url)
    }
    try FileManager.default.moveItem(at: tmp, to: url)
} catch {
    // The temporary file is best-effort cleanup: if removing it fails
    // the original error is the one worth reporting.
    do {
        try FileManager.default.removeItem(at: tmp)
    } catch {
        // nothing more to do
    }
    fail("could not write the PNG: " + error.localizedDescription)
}

let line = "[" + TAG + "] " + outPath + " — " + String(composed.width) + "px, "
    + String(text.count) + " characters encoded\n"
FileHandle.standardError.write(line.data(using: .utf8)!)
