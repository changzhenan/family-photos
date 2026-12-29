// Local OCR helper powered by Apple Vision (macOS only, fully offline).
// Usage: ocr_vision <image paths...>
// Outputs one JSON object per line: {"path": ..., "lines": [{"text": ..., "conf": ...}]}
// or {"path": ..., "error": ...} on failure.

import Foundation
import Vision
import ImageIO
import CoreGraphics

func mapOrientation(_ raw: Int) -> CGImagePropertyOrientation {
    switch raw {
    case 2: return .upMirrored
    case 3: return .down
    case 4: return .downMirrored
    case 5: return .leftMirrored
    case 6: return .right
    case 7: return .rightMirrored
    case 8: return .left
    default: return .up
    }
}

func recognize(path: String) -> [String: Any] {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        return ["path": path, "error": "cannot load image"]
    }

    var orientation: CGImagePropertyOrientation = .up
    if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
       let raw = props[kCGImagePropertyOrientation] as? Int {
        orientation = mapOrientation(raw)
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]

    let faces = VNDetectFaceRectanglesRequest()
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
    do {
        try handler.perform([faces])
        if !(faces.results ?? []).isEmpty { return ["path": path, "lines": [], "skipped": true] }
        try handler.perform([request])
    } catch {
        return ["path": path, "error": "\(error)"]
    }

    let observations = request.results ?? []
    // Sort into approximate reading order: top to bottom, then left to right.
    let sorted = observations.sorted { a, b in
        let ay = a.boundingBox.origin.y + a.boundingBox.size.height
        let by = b.boundingBox.origin.y + b.boundingBox.size.height
        if abs(ay - by) > 0.008 { return ay > by }
        return a.boundingBox.origin.x < b.boundingBox.origin.x
    }

    var lines: [[String: Any]] = []
    for obs in sorted {
        guard let candidate = obs.topCandidates(1).first else { continue }
        let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        lines.append([
            "text": text,
            "conf": Double(candidate.confidence),
        ])
    }
    return ["path": path, "lines": lines]
}

for arg in CommandLine.arguments.dropFirst() {
    autoreleasepool {
        let result = recognize(path: arg)
        if let data = try? JSONSerialization.data(withJSONObject: result, options: []),
           let text = String(data: data, encoding: .utf8) {
            print(text)
            fflush(stdout)
        }
    }
}
