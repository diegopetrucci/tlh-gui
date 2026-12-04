#!/usr/bin/env swift

import AppKit
import Foundation

private let tileColor = NSColor(
  srgbRed: 234 / 255,
  green: 88 / 255,
  blue: 12 / 255,
  alpha: 1
)
private let monogramColor = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
private let iconLogicalSize = CGSize(width: 1024, height: 1024)

private let iconSetEntries: [(name: String, pixels: Int)] = [
  ("icon_16x16.png", 16),
  ("icon_16x16@2x.png", 32),
  ("icon_32x32.png", 32),
  ("icon_32x32@2x.png", 64),
  ("icon_128x128.png", 128),
  ("icon_128x128@2x.png", 256),
  ("icon_256x256.png", 256),
  ("icon_256x256@2x.png", 512),
  ("icon_512x512.png", 512),
  ("icon_512x512@2x.png", 1024),
]

private let repoRoot = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent()
  .deletingLastPathComponent()
  .deletingLastPathComponent()
private let assetsDirectory = repoRoot.appendingPathComponent("apps/desktop/assets")

private func fail(_ code: Int, _ message: String) -> NSError {
  NSError(
    domain: "generate-desktop-icon",
    code: code,
    userInfo: [NSLocalizedDescriptionKey: message]
  )
}

private func monogramFont(size: CGFloat) -> NSFont {
  let base = NSFont.systemFont(ofSize: size, weight: .heavy)
  guard
    let descriptor = base.fontDescriptor.withDesign(.rounded),
    let rounded = NSFont(descriptor: descriptor, size: size)
  else {
    return base
  }
  return rounded
}

private func drawIcon() throws -> Data {
  guard
    let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil,
      pixelsWide: Int(iconLogicalSize.width),
      pixelsHigh: Int(iconLogicalSize.height),
      bitsPerSample: 8,
      samplesPerPixel: 4,
      hasAlpha: true,
      isPlanar: false,
      colorSpaceName: .deviceRGB,
      bytesPerRow: 0,
      bitsPerPixel: 0
    ),
    let context = NSGraphicsContext(bitmapImageRep: bitmap)
  else {
    throw fail(1, "Could not create a bitmap context")
  }

  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = context
  context.imageInterpolation = .high
  context.shouldAntialias = true

  NSBezierPath(
    roundedRect: NSRect(x: 72, y: 72, width: 880, height: 880),
    xRadius: 200,
    yRadius: 200
  ).fill(using: tileColor)

  let attributes: [NSAttributedString.Key: Any] = [
    .font: monogramFont(size: 372),
    .foregroundColor: monogramColor,
    .kern: -12,
  ]
  let monogram = "tlh" as NSString
  let textBounds = monogram.boundingRect(
    with: NSSize(
      width: CGFloat.greatestFiniteMagnitude,
      height: CGFloat.greatestFiniteMagnitude
    ),
    options: [.usesLineFragmentOrigin],
    attributes: attributes
  )
  monogram.draw(
    at: NSPoint(
      x: (iconLogicalSize.width - textBounds.width) / 2,
      y: (iconLogicalSize.height - textBounds.height) / 2 - textBounds.origin.y
    ),
    withAttributes: attributes
  )

  context.flushGraphics()
  NSGraphicsContext.restoreGraphicsState()

  guard let data = bitmap.representation(using: .png, properties: [:]) else {
    throw fail(2, "Could not encode a PNG")
  }
  return data
}

private func run(_ executable: String, _ arguments: [String]) throws {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: executable)
  process.arguments = arguments
  process.standardOutput = FileHandle.standardOutput
  process.standardError = FileHandle.standardError
  try process.run()
  process.waitUntilExit()
  guard process.terminationStatus == 0 else {
    throw fail(Int(process.terminationStatus), "\(executable) failed")
  }
}

extension NSBezierPath {
  fileprivate func fill(using color: NSColor) {
    color.setFill()
    fill()
  }
}

do {
  let iconPngPath = assetsDirectory.appendingPathComponent("icon.png")
  try drawIcon().write(to: iconPngPath, options: .atomic)

  let iconSetDirectory = URL(fileURLWithPath: NSTemporaryDirectory())
    .appendingPathComponent("tlh-icon-\(UUID().uuidString).iconset")
  try FileManager.default.createDirectory(
    at: iconSetDirectory,
    withIntermediateDirectories: true
  )
  defer {
    try? FileManager.default.removeItem(at: iconSetDirectory)
  }

  for entry in iconSetEntries {
    try run(
      "/usr/bin/sips",
      [
        "-z", String(entry.pixels), String(entry.pixels),
        iconPngPath.path,
        "--out", iconSetDirectory.appendingPathComponent(entry.name).path,
      ]
    )
  }

  try run(
    "/usr/bin/iconutil",
    [
      "-c", "icns",
      iconSetDirectory.path,
      "-o", assetsDirectory.appendingPathComponent("icon.icns").path,
    ]
  )

  print("Wrote \(assetsDirectory.path)/icon.png and icon.icns.")
} catch {
  FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
  exit(1)
}
