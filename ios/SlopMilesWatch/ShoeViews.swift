import SwiftUI

/// Asks which shoe the run is in, before anything else. The athlete picks one or says to skip it.
struct ShoeStep: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        NavigationStack {
            ShoePicker(skip: "Skip")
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

    var body: some View {
        if !phone.shoes.isEmpty || run.shoe != nil {
            NavigationLink { ShoePicker(skip: "None") } label: {
                HStack(spacing: 8) {
                    if let image = run.shoe.flatMap(phone.photo).flatMap(ShoePhoto.image) {
                        // Fills the row's rounded end.
                        Color.clear.frame(width: 54 * WatchSize.scale)
                            .overlay { Image(uiImage: image).resizable().scaledToFill() }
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
        }
    }
}

/// The rotation in its order, each shoe's photo as wide as the screen.
private struct ShoePicker: View {
    /// What the button for no shoe says.
    var skip: LocalizedStringKey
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
            }
            .padding(.bottom, WatchSize.bottom)
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button(skip) { pick(nil) } }
        }
    }

    private func pick(_ shoe: WatchShoe?) {
        run.wear(shoe)
        dismiss()
    }
}

/// Keeps the photos it has read, since the screens they're on update every second.
private enum ShoePhoto {
    private static let cache = NSCache<NSURL, UIImage>()

    static func image(at file: URL) -> UIImage? {
        if let image = cache.object(forKey: file as NSURL) { return image }
        guard let image = (try? Data(contentsOf: file)).flatMap(UIImage.init(data:)) else { return nil }
        cache.setObject(image, forKey: file as NSURL)
        return image
    }
}

private struct ShoeCard: View {
    var shoe: WatchShoe
    var photo: URL?
    var isWorn: Bool
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        Group {
            if let image = photo.flatMap(ShoePhoto.image) {
                // Cropped to the shape it has on the iPhone.
                Color.clear.aspectRatio(6 / 5, contentMode: .fit)
                    .overlay { Image(uiImage: image).resizable().scaledToFill() }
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
