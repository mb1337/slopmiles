import Foundation
import UIKit

/// Resizes and normalizes EXIF orientation on camera / library shoe photos before upload.
nonisolated enum ShoeImageProcessor {
    static let maxDimension: CGFloat = 640
    static let jpegQuality: CGFloat = 0.84

    enum ImageError: LocalizedError {
        case unreadable
        case encodingFailed

        var errorDescription: String? {
            switch self {
            case .unreadable: String(localized: "Couldn't read that photo. Please try a different image.")
            case .encodingFailed: String(localized: "Couldn't compress that photo for upload.")
            }
        }
    }

    static func prepareUpload(from rawData: Data) throws -> (jpegData: Data, dataURL: String, preview: UIImage) {
        guard let image = UIImage(data: rawData) else { throw ImageError.unreadable }
        return try prepareUpload(from: image)
    }

    static func prepareUpload(from image: UIImage) throws -> (jpegData: Data, dataURL: String, preview: UIImage) {
        let size = image.size
        guard size.width > 0, size.height > 0 else { throw ImageError.unreadable }

        let scale = min(1, maxDimension / max(size.width, size.height))
        let targetSize = CGSize(
            width: max(1, (size.width * scale).rounded()),
            height: max(1, (size.height * scale).rounded())
        )

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
        // Drawing via UIImage.draw(in:) bakes EXIF orientation upright so server images never rotate sideways.
        let normalized = renderer.image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: targetSize))
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }

        guard let jpegData = normalized.jpegData(compressionQuality: jpegQuality) else {
            throw ImageError.encodingFailed
        }
        let dataURL = "data:image/jpeg;base64,\(jpegData.base64EncodedString())"
        return (jpegData, dataURL, normalized)
    }
}

/// Authenticated in-memory image cache for shoe thumbnails (`GET /api/shoes/:id/image` requires Bearer auth).
final class ShoeImageStore {
    private let cache = NSCache<NSString, UIImage>()
    private var inFlight: [String: Task<UIImage?, Never>] = [:]

    init() {
        cache.countLimit = 64
    }

    func cachedImage(for key: String) -> UIImage? {
        cache.object(forKey: key as NSString)
    }

    func prime(_ image: UIImage, for key: String) {
        cache.setObject(image, forKey: key as NSString)
    }

    func removeAll() {
        for task in inFlight.values { task.cancel() }
        inFlight.removeAll()
        cache.removeAllObjects()
    }

    func loadImage(shoeID: String, version: String?, cacheKey: String, client: APIClient) async -> UIImage? {
        if let hit = cachedImage(for: cacheKey) { return hit }
        if let existing = inFlight[cacheKey] { return await existing.value }

        let task = Task<UIImage?, Never> {
            guard let data = try? await client.shoeImageData(id: shoeID, version: version),
                  !Task.isCancelled,
                  let image = UIImage(data: data)
            else { return nil }
            // Decompress off the main thread so scrolling lists don't hitch on first draw.
            return await image.byPreparingForDisplay() ?? image
        }
        inFlight[cacheKey] = task
        let result = await task.value
        inFlight[cacheKey] = nil
        if let result {
            cache.setObject(result, forKey: cacheKey as NSString)
        }
        return result
    }
}
