// swift-tools-version: 5.9
import PackageDescription

// The package and product are named HibikiProbe because that is the name Capacitor derives from
// the npm package ("hibiki-probe") and what it puts in CapApp-SPM/Package.swift.
let package = Package(
    name: "HibikiProbe",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "HibikiProbe",
            targets: ["HibikiProbePlugin"])
    ],
    dependencies: [
        // The same path @capacitor/ios uses from node_modules: CapApp-SPM/symlinks/capacitor-ios.
        .package(name: "capacitor-ios", path: "../../App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(
            name: "HibikiProbePlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/HibikiProbePlugin")
    ]
)
