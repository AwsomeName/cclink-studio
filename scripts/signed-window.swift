// Fixed, local macOS observer for the historical signed update pair.
// No port, re-signing, injected code or accessibility permission prompts.
import AppKit
import ApplicationServices

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let args = CommandLine.arguments
guard args.count == 5, let pid = Int32(args[1]), pid > 1,
      ["0.1.103", "0.1.104"].contains(args[3]),
      ["verify", "close"].contains(args[4]) else { fail("Invalid fixture arguments") }
let target = URL(fileURLWithPath: args[2]).resolvingSymlinksInPath()
guard target.path.hasPrefix("/private/tmp/cclink-update-signed-smoke-"),
      target.lastPathComponent == "Studio.app",
      Bundle(url: target)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String == args[3]
else { fail("Unexpected temporary app or version") }
guard AXIsProcessTrusted() else { fail("Signed window check requires macOS Accessibility access") }

func attribute(_ item: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(item, key as CFString, &value) == .success else { return nil }
    return value
}

let expected = "CCLink Studio 开源版 v" + args[3]
func hasStatus(_ node: AXUIElement, _ inWebArea: Bool = false, depth: Int = 0) -> Bool {
    if depth > 60 { return false }
    let role = attribute(node, "AXRole") as? String
    if inWebArea && role == "AXStaticText" &&
       (attribute(node, "AXValue") as? String == expected || attribute(node, "AXTitle") as? String == expected) {
        return true
    }
    let children = attribute(node, "AXChildren") as? [AXUIElement] ?? []
    return children.reversed().contains { hasStatus($0, inWebArea || role == "AXWebArea", depth: depth + 1) }
}

let deadline = Date().addingTimeInterval(60)
let element = AXUIElementCreateApplication(pid)
while Date() < deadline {
    if let app = NSRunningApplication(processIdentifier: pid), let path = app.bundleURL {
        guard path.resolvingSymlinksInPath().path == target.path else { fail("Fixture PID mismatch") }
        AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        let windows = attribute(element, "AXWindows") as? [AXUIElement] ?? []
        if windows.contains(where: { hasStatus($0) }) {
            if args[4] == "close" && !app.terminate() { fail("Normal termination refused") }
            exit(0)
        }
    }
    Thread.sleep(forTimeInterval: 0.25)
}
fail("Missing rendered status label: " + expected)
