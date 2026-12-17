// Offline feasibility measurement. This program draws only fixed fictional text in memory.
// It never enumerates windows, reads files, connects to any service or requests screen access.
import AppKit
import Vision

let samples = [
    "新材料试产群",
    "林工：周四交样，数量 120 件。",
    "小杜：能改到周五吗？还没确认。",
    "含税单价 ¥1,280.50",
    "林工：先别发货！",
    "收到",
    "收到",
    "你收到了一条消息"
]
func measure(scale: Int, dark: Bool) throws {
    let width = 480 * scale
    let height = 416 * scale
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    context.setFillColor(CGColor(gray: dark ? 0.12 : 0.94, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: 480, height: 416))
    for (i, line) in samples.enumerated() {
        let x = i == 5 ? 386 : 20
        let y = 370 - 50 * i
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 15), .foregroundColor: dark ? NSColor.white : NSColor.black
        ]
        context.setFillColor(CGColor(gray: dark ? 0.23 : 1, alpha: 1))
        context.fill(CGRect(x: x - 8, y: y - 6, width: Int((line as NSString).size(withAttributes: attrs).width) + 18, height: 33))
        (line as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: attrs)
    }
    NSGraphicsContext.restoreGraphicsState()
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.recognitionLanguages = ["zh-Hans", "en-US"]
    req.usesLanguageCorrection = false
    let handler = VNImageRequestHandler(cgImage: context.makeImage()!, options: [:])
    try handler.perform([req])
    let rows = (req.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
    var lines = Array(repeating: "", count: samples.count)
    for row in rows {
        let index = Int(((380 - row.boundingBox.midY * 416) / 50).rounded())
        if lines.indices.contains(index) { lines[index] += row.topCandidates(1).first?.string ?? "" }
    }
    print("scale=\(scale) dark=\(dark) observations=\(rows.count) exact=\(zip(samples,lines).filter{$0 == $1}.count)/\(samples.count)")
    for (expected, actual) in zip(samples, lines) where expected != actual {
        print("  \(expected) → \(actual)")
    }
}
do {
    for scale in [1,2] {
        for dark in [false,true] { try measure(scale:scale, dark:dark) }
    }
} catch {
    print("Vision error: \(error)")
    exit(1)
}
