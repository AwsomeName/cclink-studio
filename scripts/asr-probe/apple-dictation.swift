// Slice 0 对照组：用 macOS 26 Speech 框架的 DictationTranscriber（系统听写所用模型）离线识别一批 WAV，
// 代替真人连按 Fn 听写。输出 “id<TAB>文本”，可直接交给 score.cjs --dictation。
//
// 编译：swiftc -O scripts/asr-probe/apple-dictation.swift -o <输出>/apple-dictation
// 运行：<输出>/apple-dictation <wav 目录> [zh_CN] > dictation.tsv
import AVFoundation
import Foundation
import Speech

@main
struct AppleDictation {
  static func main() async {
    let args = CommandLine.arguments
    guard args.count >= 2 else {
      FileHandle.standardError.write("用法：apple-dictation <wav 目录> [locale]\n".data(using: .utf8)!)
      exit(2)
    }
    let dir = URL(fileURLWithPath: args[1])
    let locale = Locale(identifier: args.count >= 3 ? args[2] : "zh_CN")
    do {
      let probe = DictationTranscriber(locale: locale, preset: .longDictation)
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [probe]) {
        FileHandle.standardError.write("正在安装系统听写模型…\n".data(using: .utf8)!)
        try await request.downloadAndInstall()
      }
      let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
        .filter { $0.pathExtension == "wav" }
        .sorted { $0.lastPathComponent < $1.lastPathComponent }
      for url in files {
        let id = url.deletingPathExtension().lastPathComponent
        let started = Date()
        let transcriber = DictationTranscriber(locale: locale, preset: .longDictation)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        async let text: String = transcriber.results.reduce("") { acc, result in
          result.isFinal ? acc + String(result.text.characters) : acc
        }
        let file = try AVAudioFile(forReading: url)
        try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
        let out = try await text
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        let clean = out.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\t", with: " ")
        print("\(id)\t\(clean)")
        FileHandle.standardError.write("\(id) \(ms)ms \(clean)\n".data(using: .utf8)!)
      }
    } catch {
      FileHandle.standardError.write("失败：\(error)\n".data(using: .utf8)!)
      exit(1)
    }
  }
}
