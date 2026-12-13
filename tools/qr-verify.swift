// tools/qr-verify.swift — decode a QR code from a PNG, independently.
//
// WHY THIS EXISTS
//
//   lib/twin-qr.js is a from-scratch QR encoder. A from-scratch encoder
//   that is merely SELF-consistent is worth nothing: it will happily
//   produce a square that no camera can read. So the encoder is checked
//   against an implementation that shares no code with it — macOS's own
//   Core Image.
//
//   This tool answers the phone's real question: if a PNG of this matrix
//   comes back with the same text that went in, the QR code is real.
//
//   (Core Image's CIDetector, rather than the Vision framework's request
//   objects: the request classes moved in macOS 26's SDK, and the
//   detector is the one that still reads every QR on this machine.)
//
//   macOS only. Where it is absent, the test suite skips the round trip
//   and says so — it never pretends to have verified.
//
//   swift tools/qr-verify.swift <file.png>

import Foundation
import CoreImage

let arguments = CommandLine.arguments
guard arguments.count > 1 else {
    FileHandle.standardError.write("usage: qr-verify <file.png>\n".data(using: .utf8)!)
    exit(2)
}

let url = URL(fileURLWithPath: arguments[1])
guard let image = CIImage(contentsOf: url) else {
    FileHandle.standardError.write("could not read the image at \(url.path)\n".data(using: .utf8)!)
    exit(2)
}

guard let detector = CIDetector(
    ofType: CIDetectorTypeQRCode,
    context: CIContext(),
    options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]
) else {
    FileHandle.standardError.write("could not make a QR detector\n".data(using: .utf8)!)
    exit(2)
}

let features = detector.features(in: image).compactMap { $0 as? CIQRCodeFeature }
if features.isEmpty {
    FileHandle.standardError.write("no QR code was found in the image\n".data(using: .utf8)!)
    exit(1)
}

for feature in features {
    print(feature.messageString ?? "")
}
