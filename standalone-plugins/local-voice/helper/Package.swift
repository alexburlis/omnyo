// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "OmnyoLocalVoice",
  platforms: [.macOS(.v14)],
  dependencies: [
    .package(
      url: "https://github.com/alexburlis/FluidAudio.git",
      revision: "b28b40cafb09c4ae6ff81492b88426995cfce48a", traits: []
    )
  ],
  targets: [
    .executableTarget(
      name: "OmnyoLocalVoice", dependencies: [.product(name: "FluidAudio", package: "FluidAudio")],
      path: "Sources/LocalVoice"
    )
  ]
)
