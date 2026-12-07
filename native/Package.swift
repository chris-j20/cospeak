// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SpeechWorker",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "../vendor/FluidAudio")],
    targets: [
        .executableTarget(
            name: "SpeechWorker",
            dependencies: [.product(name: "FluidAudio", package: "FluidAudio")],
            path: "Sources"
        )
    ]
)
