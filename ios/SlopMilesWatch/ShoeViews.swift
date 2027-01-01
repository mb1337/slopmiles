import ImageIO
import SwiftUI

/// Asks which shoe the run is in, before anything else. The athlete picks one or none, or skips the workout.
struct ShoeStep: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        NavigationStack {
            ShoePicker(offersSkip: true)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", systemImage: "xmark") { run.cancel() }
                    }
                }
        }
    }
}

/// The shoe the run is in, which opens the photos to pick another. Nothing without shoes to pick from.
struct ShoeLink: View {
    @Environment(RunSession.self) private var run
    @Environment(PhoneLink.self) private var phone
    @State private var loaded: ShoePhoto.Loaded?

    private var photoURL: URL? { run.shoe.flatMap(phone.photo) }

    var body: some View {
        let shown = ShoePhoto.image(loaded, at: photoURL, maxPixels: ShoePhoto.thumbnailPixels)
        if !phone.shoes.isEmpty || run.shoe != nil {
            NavigationLink { ShoePicker() } label: {
                HStack(spacing: 8) {
                    if let shown {
                        // Fills the row's rounded end.
                        Color.clear.frame(width: 54 * WatchSize.scale)
                            .overlay { Image(uiImage: shown).resizable().scaledToFill() }
                            .clipped()
                    } else {
                        Image(systemName: "shoe.fill").foregroundStyle(run.shoe?.color ?? .secondary)
                            .padding(.leading, 10 * WatchSize.scale)
                    }
                    Text(run.shoe?.name ?? String(localized: "No Shoe"))
                        .foregroundStyle(run.shoe == nil ? .secondary : .primary)
                        .lineLimit(1).minimumScaleFactor(0.7)
                    Spacer(minLength: 0)
                }
                .font(.footnote.weight(.medium))
                .padding(.trailing, 10 * WatchSize.scale)
                .frame(height: 36 * WatchSize.scale)
                .background(.quaternary)
                .clipShape(.capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(run.shoe.map { Text("Shoe: \($0.name)") } ?? Text("No Shoe"))
            .accessibilityHint("Changes the shoe")
            .task(id: photoURL) {
                let photo = await ShoePhoto.load(at: photoURL, maxPixels: ShoePhoto.thumbnailPixels)
                if !Task.isCancelled { loaded = photo }
            }
        }
    }
}

/// The rotation in its order, each shoe's photo as wide as the screen.
private struct ShoePicker: View {
    /// Below the shoes, a button to skip the whole workout.
    var offersSkip = false
    @Environment(RunSession.self) private var run
    @Environment(PhoneLink.self) private var phone
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 8 * WatchSize.scale) {
                ForEach(phone.shoes) { shoe in
                    let isWorn = run.shoe?.id == shoe.id
                    Button { pick(shoe) } label: { ShoeCard(shoe: shoe, photo: phone.photo(of: shoe), isWorn: isWorn) }
                        .buttonStyle(CardStyle())
                        .accessibilityAddTraits(isWorn ? .isSelected : [])
                }
                if offersSkip, run.skippable != nil {
                    Button("Skip Workout", systemImage: "forward.end.fill") { run.skipWorkout() }
                }
            }
            .padding(.bottom, WatchSize.bottom)
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button("None") { pick(nil) } }
        }
    }

    private func pick(_ shoe: WatchShoe?) {
        run.wear(shoe)
        dismiss()
    }
}

/// Downsamples and caches shoe photos with bounded memory so scrolling never decodes full images on the main thread.
private enum ShoePhoto {
    /// A photo with the file it's from, so it's never shown for another shoe.
    struct Loaded {
        var file: URL
        var image: UIImage
    }

    static let thumbnailPixels = 120
    static let cardPixels = 420

    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 24
        cache.totalCostLimit = 8 * 1024 * 1024
        return cache
    }()

    private static func key(for file: URL, maxPixels: Int) -> NSString {
        "\(file.path)#\(maxPixels)" as NSString
    }

    /// The photo to show for `file`, if it's there already.
    static func image(_ loaded: Loaded?, at file: URL?, maxPixels: Int) -> UIImage? {
        guard let file else { return nil }
        if let loaded, loaded.file == file { return loaded.image }
        return cached(at: file, maxPixels: maxPixels)
    }

    private static func cached(at file: URL, maxPixels: Int) -> UIImage? {
        cache.object(forKey: key(for: file, maxPixels: maxPixels))
    }

    static func load(at file: URL?, maxPixels: Int) async -> Loaded? {
        guard let file else { return nil }
        if let hit = cached(at: file, maxPixels: maxPixels) { return Loaded(file: file, image: hit) }
        let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
            Self.decodeDownsampled(at: file, maxPixels: maxPixels)
        }.value
        if let decoded {
            let cost = Int(decoded.size.width * decoded.scale * decoded.size.height * decoded.scale) * 4
            cache.setObject(decoded, forKey: key(for: file, maxPixels: maxPixels), cost: max(1, cost))
        }
        return decoded.map { Loaded(file: file, image: $0) }
    }

    private nonisolated static func decodeDownsampled(at file: URL, maxPixels: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

private struct ShoeCard: View {
    var shoe: WatchShoe
    var photo: URL?
    var isWorn: Bool
    @Environment(PhoneLink.self) private var phone
    @State private var loaded: ShoePhoto.Loaded?

    var body: some View {
        let shown = ShoePhoto.image(loaded, at: photo, maxPixels: ShoePhoto.cardPixels)
        Group {
            if let shown {
                // Cropped to the shape it has on the iPhone.
                Color.clear.aspectRatio(6 / 5, contentMode: .fit)
                    .overlay { Image(uiImage: shown).resizable().scaledToFill() }
                    .clipped()
            } else {
                // Without a photo, only its name tells it apart.
                VStack(spacing: 4) {
                    Image(systemName: "shoe.fill").font(.system(size: 50 * WatchSize.scale)).foregroundStyle(shoe.color)
                    Text(shoe.name).font(.headline).multilineTextAlignment(.center).lineLimit(2)
                }
                .padding(.horizontal, WatchSize.side)
                .padding(.top, 34 * WatchSize.scale)
                .padding(.bottom, WatchSize.side)
                .frame(maxWidth: .infinity)
                .background(.quaternary)
            }
        }
        .overlay(alignment: .topTrailing) {
            Text(UnitFormatter(units: phone.units).distance(meters: shoe.meters, decimals: 0))
                .font(.system(.footnote, design: .rounded, weight: .semibold)).monospacedDigit()
                .badge()
        }
        .overlay(alignment: .topLeading) {
            if isWorn { Image(systemName: "checkmark").font(.footnote.bold()).foregroundStyle(Color.slop).badge() }
        }
        .clipShape(.rect(cornerRadius: 14 * WatchSize.scale))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(shoe.name), \(UnitFormatter(units: phone.units).distance(meters: shoe.meters, decimals: 0))")
        .task(id: photo) {
            let latest = await ShoePhoto.load(at: photo, maxPixels: ShoePhoto.cardPixels)
            if !Task.isCancelled { loaded = latest }
        }
    }
}

private extension View {
    /// Readable on any photo.
    func badge() -> some View {
        padding(.horizontal, 8).padding(.vertical, 3)
            .foregroundStyle(.white)
            .background(.black.opacity(0.65), in: .capsule)
            .padding(8 * WatchSize.scale)
    }
}

private struct CardStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(.rect).opacity(configuration.isPressed ? 0.6 : 1)
    }
}

private extension WatchShoe {
    var color: Color { accent.map(Color.init(hex:)) ?? .secondary }
}
