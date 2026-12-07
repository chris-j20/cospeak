import FluidAudio
import Foundation

struct TranscribeRequest: Decodable {
    let path: String
}

struct Reply: Encodable {
    let ready: Bool?
    let result: ASRResult?
    let error: String?
}

func emit(_ reply: Reply) throws {
    let data = try JSONEncoder().encode(reply)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}

do {
    guard CommandLine.arguments.count == 3, ["mini", "pro"].contains(CommandLine.arguments[2]) else {
        throw NSError(domain: "SpeechWorker", code: 1, userInfo: [NSLocalizedDescriptionKey: "Expected model directory and mini or pro"])
    }
    let models = try await AsrModels.loadLocalOnly(
        from: URL(fileURLWithPath: CommandLine.arguments[1]), version: CommandLine.arguments[2] == "pro" ? .v3 : .fluidParakeetMini
    )
    let manager = AsrManager()
    try await manager.initialize(models: models)
    try emit(Reply(ready: true, result: nil, error: nil))
    while let line = readLine() {
        do {
            let request = try JSONDecoder().decode(TranscribeRequest.self, from: Data(line.utf8))
            let result = try await manager.transcribe(URL(fileURLWithPath: request.path))
            try emit(Reply(ready: nil, result: result, error: nil))
        } catch {
            try emit(Reply(ready: nil, result: nil, error: error.localizedDescription))
        }
    }
} catch {
    try? emit(Reply(ready: false, result: nil, error: error.localizedDescription))
    exit(1)
}
