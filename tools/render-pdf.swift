import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
let inputPath = value(after: "--input") ?? ""
let outputPath = value(after: "--output") ?? ""
let targetWidth = Int(value(after: "--width") ?? "384") ?? 384

guard !inputPath.isEmpty, !outputPath.isEmpty else {
  fail("usage: render-pdf --input input.pdf --output output.png --width 384")
}

guard let document = CGPDFDocument(URL(fileURLWithPath: inputPath) as CFURL), document.numberOfPages > 0 else {
  fail("cannot open PDF: \(inputPath)")
}

struct PagePlan {
  let page: CGPDFPage
  let box: CGRect
  let height: Int
}

var pages = [PagePlan]()
var totalHeight = 0

for index in 1...document.numberOfPages {
  guard let page = document.page(at: index) else { continue }
  let box = page.getBoxRect(.cropBox).isEmpty ? page.getBoxRect(.mediaBox) : page.getBoxRect(.cropBox)
  let scale = CGFloat(targetWidth) / max(1, box.width)
  let height = max(1, Int(ceil(box.height * scale)))
  pages.append(PagePlan(page: page, box: box, height: height))
  totalHeight += height
}

guard !pages.isEmpty else {
  fail("PDF has no renderable pages: \(inputPath)")
}

let colorSpace = CGColorSpaceCreateDeviceRGB()
let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
guard let context = CGContext(
  data: nil,
  width: targetWidth,
  height: totalHeight,
  bitsPerComponent: 8,
  bytesPerRow: targetWidth * 4,
  space: colorSpace,
  bitmapInfo: bitmapInfo
) else {
  fail("cannot create bitmap context")
}

context.setFillColor(CGColor(gray: 1, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: targetWidth, height: totalHeight))
context.interpolationQuality = .high

var y = totalHeight
for plan in pages {
  y -= plan.height
  let scale = CGFloat(targetWidth) / max(1, plan.box.width)

  context.saveGState()
  context.translateBy(x: 0, y: CGFloat(y))
  context.scaleBy(x: scale, y: scale)
  context.translateBy(x: -plan.box.minX, y: -plan.box.minY)
  context.drawPDFPage(plan.page)
  context.restoreGState()
}

guard let image = context.makeImage() else {
  fail("cannot create output image")
}

let outputURL = URL(fileURLWithPath: outputPath) as CFURL
guard let destination = CGImageDestinationCreateWithURL(outputURL, UTType.png.identifier as CFString, 1, nil) else {
  fail("cannot create PNG destination: \(outputPath)")
}

CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else {
  fail("cannot write PNG: \(outputPath)")
}

func value(after flag: String) -> String? {
  guard let index = args.firstIndex(of: flag), args.indices.contains(index + 1) else {
    return nil
  }
  return args[index + 1]
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}
