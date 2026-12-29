// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HibikiDownloads",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "HibikiDownloads",
            targets: ["HibikiDownloadsPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(
            name: "HibikiDownloadsPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/HibikiDownloadsPlugin")
    ]
)
