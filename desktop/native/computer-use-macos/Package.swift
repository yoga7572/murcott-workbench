// swift-tools-version: 6.0

import PackageDescription

let package = Package(
    name: "MurcottComputerUseMacOS",
    platforms: [
        // Keep equal to MACOS_DEPLOYMENT_TARGET, the helper's LSMinimumSystemVersion (#20418).
        .macOS("13.4")
    ],
    products: [
        .library(
            name: "MurcottComputerUseMacOSCore",
            targets: ["MurcottComputerUseMacOSCore"]
        ),
        .executable(
            name: "murcott-computer-use-macos",
            targets: ["MurcottComputerUseMacOS"]
        )
    ],
    targets: [
        .target(
            name: "MurcottComputerUseMacOSCore",
            path: "Sources/MurcottComputerUseMacOSCore"
        ),
        .executableTarget(
            name: "MurcottComputerUseMacOS",
            dependencies: ["MurcottComputerUseMacOSCore"],
            path: "Sources/MurcottComputerUseMacOS"
        ),
        .testTarget(
            name: "MurcottComputerUseMacOSTests",
            dependencies: ["MurcottComputerUseMacOSCore"],
            path: "Tests/MurcottComputerUseMacOSTests"
        )
    ]
)
