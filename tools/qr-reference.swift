// tools/qr-reference.swift — generate a reference QR PNG with Core Image.
//
// The referee for the referee. If the verifier can read a QR that macOS
// itself produced, then the verifier and the PNG pipeline are sound, and
// anything lib/twin-qr.js produces that the verifier rejects is a fault in
// the encoder — not in the test harness.
//
//   swift tools/qr-reference.swift <file.png> "the payload"

import Foundation
import CoreImage

let arguments = CommandLine.arguments
guard arguments.count > 2 else {
    FileHandle.standardError.write("usage: qr-reference <file.png> <payload>\n".data(using: .utf8)!)
    exit(2)
}

let payload = arguments[2]
let filter = CIFilter(name: "CIQRCodeGenerator")!
filter.setValue(Data(payload.utf8), forKey: "inputMessage")
filter.setValue(CommandLine.arguments.count > 3 ? CommandLine.arguments[3] : "M", forKey: "inputCorrectionLevel")

guard let qr = filter.outputImage else {
    FileHandle.standardError.write("the QR generator produced nothing\n".data(using: .utf8)!)
    exit(2)
}

// Scale it up so the detector has something to work with. The quiet zone
// is added afterwards, as a white border of whole modules.
let scaled = qr.transformed(by: CGAffineTransform(scaleX: 10, y: 10))

let quiet = 4.0
let border = scaled.transformed(by: CGAffineTransform(translationX: -quiet, y: -quiet))
    .cropped(to: scaled.extent.insetBy(dx: -quiet, dy: -quiet))
let withQuiet = border.composited(
    over: CIFilter(name: "CIConstantColorGenerator")!.outputImage!
        .cropped(to: border.extent)
)
let composited = withQuiet

let context = CIContext()
let data = context.pngRepresentation(
    of: composited,
    format: .RGBA8,
    colorSpace: CGColorSpaceCreateDeviceRGB()
) ?? Data()
try! data.write(to: URL(fileURLWithPath: arguments[1]))
print("wrote \(arguments[1]) — \(composited.extent.width)x\(composited.extent.height)")
