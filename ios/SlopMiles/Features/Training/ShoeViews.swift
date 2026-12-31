import AppIntents
import AVFoundation
import PhotosUI
import SwiftUI
import UIKit

// MARK: - Authenticated shoe thumbnail

struct ShoeThumbnailView: View {
    enum Size {
        case xs, sm, md, lg

        var dimensions: CGSize {
            switch self {
            case .xs: CGSize(width: 16, height: 16)
            case .sm: CGSize(width: 28, height: 28)
            case .md: CGSize(width: 96, height: 80)
            case .lg: CGSize(width: 96, height: 84)
            }
        }

        var cornerRadius: CGFloat {
            switch self {
            case .xs: 4
            case .sm: 8
            case .md: 14
            case .lg: 14
            }
        }

        var iconSize: CGFloat {
            switch self {
            case .xs: 9
            case .sm: 13
            case .md: 28
            case .lg: 30
            }
        }
    }

    let shoe: Shoe?
    var previewOverride: UIImage?
    var size: Size = .sm
    /// When set, shown under the placeholder icon if there is no photo.
    var fallbackLabel: String?

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var loadedImage: UIImage?

    private var accent: Color? {
        shoe?.accentHex.map(ShoeAccent.shades).map { Color(light: $0.light, dark: $0.dark) }
    }
    private var isSmall: Bool { size == .xs || size == .sm }

    private var cacheKey: String {
        guard let shoe, shoe.hasImage else { return "" }
        return shoe.imageCacheKey
    }

    private var displayedImage: UIImage? {
        if let previewOverride { return previewOverride }
        if !cacheKey.isEmpty, let cached = session.shoeImages.cachedImage(for: cacheKey) {
            return cached
        }
        return loadedImage
    }

    var body: some View {
        let dims = size.dimensions
        let shape = RoundedRectangle(cornerRadius: size.cornerRadius, style: .continuous)

        ZStack {
            theme.panel
            if let image = displayedImage {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .frame(width: dims.width, height: dims.height)
                    .clipped()
            } else if let fallbackLabel {
                VStack(spacing: 3) {
                    Image(systemName: "shoe.2.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(SlopTheme.muted)
                    Text(fallbackLabel)
                        .bodyFont(11, weight: .bold)
                        .foregroundStyle(SlopTheme.ink)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .minimumScaleFactor(0.8)
                }
                .padding(6)
                // Below the mileage in the corner.
                .padding(.top, 12)
            } else {
                Image(systemName: "shoe.2.fill")
                    .font(.system(size: size.iconSize, weight: .semibold))
                    .foregroundStyle(SlopTheme.muted)
            }
        }
        .frame(width: dims.width, height: dims.height)
        .overlay(alignment: .bottom) {
            // The shoe's own color: a stripe here, or a ring on the small sizes below. The gap keeps the
            // stripe apart from a photo of the same color.
            if let accent, !isSmall {
                accent.frame(height: 6)
                    .padding(.top, 2)
                    .background(theme.ground)
            }
        }
        .clipShape(shape)
        .overlay(shape.strokeBorder(isSmall ? accent ?? SlopTheme.borderStrong : SlopTheme.borderStrong, lineWidth: isSmall && accent != nil ? 1.5 : 1))
        .accessibilityHidden(true)
        .task(id: cacheKey) {
            guard previewOverride == nil, let shoe, shoe.hasImage else {
                loadedImage = nil
                return
            }
            if let cached = session.shoeImages.cachedImage(for: cacheKey) {
                loadedImage = cached
                return
            }
            loadedImage = await session.shoeImages.loadImage(
                shoeID: shoe.id,
                version: shoe.imageUpdatedAt,
                cacheKey: cacheKey,
                client: session.client
            )
        }
    }
}

// MARK: - Native camera capture

enum CameraAuthorization {
    enum Failure: LocalizedError {
        case unavailable
        case denied

        var errorDescription: String? {
            switch self {
            case .unavailable:
                String(localized: "Camera isn't available on this device. Choose a photo from your library instead.")
            case .denied:
                String(localized: "Camera access is disabled for SlopMiles. Enable it in Settings to take shoe photos.")
            }
        }
    }

    static var isCameraAvailable: Bool {
        UIImagePickerController.isSourceTypeAvailable(.camera)
    }

    static func ensureAuthorized() async throws {
        guard isCameraAvailable else { throw Failure.unavailable }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            return
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            if !granted { throw Failure.denied }
        case .denied, .restricted:
            throw Failure.denied
        @unknown default:
            throw Failure.unavailable
        }
    }
}

struct CameraCaptureView: UIViewControllerRepresentable {
    let onImageCaptured: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator {
        Coordinator(onImageCaptured: onImageCaptured, dismiss: dismiss)
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        private let onImageCaptured: (UIImage) -> Void
        private let dismiss: DismissAction

        init(onImageCaptured: @escaping (UIImage) -> Void, dismiss: DismissAction) {
            self.onImageCaptured = onImageCaptured
            self.dismiss = dismiss
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            if let image = (info[.editedImage] ?? info[.originalImage]) as? UIImage {
                onImageCaptured(image)
            }
            dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            dismiss()
        }
    }
}

// MARK: - Single-tap shoe selector on Training runs

struct RunShoeQuickPicker: View {
    let run: SyncedRun
    /// In a run's details: one row naming the shoe, which opens the full picker when tapped.
    var collapsible = false
    var onAddShoe: (() -> Void)?

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var isExpanded = false

    private var selectableShoes: [Shoe] {
        session.shoes.filter { !$0.retired || $0.id == run.shoeId }
    }

    private var assignedShoe: Shoe? {
        session.shoe(id: run.shoeId)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if collapsible, !selectableShoes.isEmpty {
                disclosureRow
            }

            if selectableShoes.isEmpty {
                if let onAddShoe {
                    Button(action: onAddShoe) {
                        HStack(spacing: 6) {
                            Image(systemName: "shoe.2.fill")
                                .font(.system(size: 13))
                                .foregroundStyle(theme.accent)
                            Text("Add a shoe to track mileage")
                                .bodyFont(12, weight: .bold)
                                .foregroundStyle(SlopTheme.body)
                        }
                        .padding(.horizontal, 12)
                        .frame(minHeight: 40)
                        .background(theme.panel.opacity(0.6), in: .rect(cornerRadius: 12))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12)
                                .strokeBorder(SlopTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                        )
                    }
                    .buttonStyle(.plain)
                }
            } else if !collapsible || isExpanded {
                ShoeChips(shoes: selectableShoes, selectedID: run.shoeId, onAddShoe: onAddShoe) { shoe in
                    withAnimation(AccordionReveal.animation) { isExpanded = false }
                    Task {
                        await $error.capture("Couldn't update shoe") {
                            try await session.setRunShoe(runID: run.id, shoeID: shoe?.id)
                        }
                    }
                }
                .id(run.id)
            }
        }
        .sensoryFeedback(.selection, trigger: run.shoeId)
        .errorAlert($error)
    }

    private var disclosureRow: some View {
        Button {
            withAnimation(AccordionReveal.animation) { isExpanded.toggle() }
        } label: {
            HStack(spacing: 8) {
                Text("Shoe")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
                if let assignedShoe {
                    ShoeThumbnailView(shoe: assignedShoe, size: .sm)
                }
                Text(assignedShoe?.displayName ?? String(localized: "None"))
                    .bodyFont(12, weight: .semibold)
                    .foregroundStyle(assignedShoe == nil ? SlopTheme.muted : SlopTheme.body)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(isExpanded ? theme.accent : SlopTheme.faint)
                    .rotationEffect(.degrees(isExpanded ? 180 : 0))
            }
            .frame(minHeight: 36)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Shoe: \(assignedShoe?.displayName ?? String(localized: "None"))")
        .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
        .accessibilityHint("Shows shoes to choose from")
    }
}

/// One row of shoe photos that scrolls sideways, however many there are. A tap picks one, and another
/// takes it back.
struct ShoeChips: View {
    let shoes: [Shoe]
    let selectedID: String?
    var onAddShoe: (() -> Void)?
    let pick: (Shoe?) -> Void

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    /// Opens on the run's shoe, so it's in view when the row scrolls.
    @State private var scrolledShoeID: String?

    var body: some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 8) {
                ForEach(shoes) { shoe in
                    shoeChip(shoe)
                        .id(shoe.id)
                }
                if let onAddShoe {
                    Button(action: onAddShoe) {
                        Image(systemName: "plus")
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(SlopTheme.muted)
                            .frame(width: 64, height: ShoeThumbnailView.Size.md.dimensions.height)
                            .background(theme.ground, in: .rect(cornerRadius: 14))
                            .overlay(
                                RoundedRectangle(cornerRadius: 14)
                                    .strokeBorder(SlopTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
                            )
                            .padding(4)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Add shoe")
                }
            }
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollPosition(id: $scrolledShoeID, anchor: .center)
        .onAppear { scrolledShoeID = selectedID }
    }

    private func shoeChip(_ shoe: Shoe) -> some View {
        let isSelected = selectedID == shoe.id
        let shape = RoundedRectangle(cornerRadius: ShoeThumbnailView.Size.md.cornerRadius + 4, style: .continuous)
        return Button {
            pick(isSelected ? nil : shoe)
        } label: {
            ZStack(alignment: .bottomTrailing) {
                ShoeThumbnailView(shoe: shoe, size: .md, fallbackLabel: shoe.displayName)
                    .overlay(alignment: .topTrailing) {
                        // Readable on any photo, as on the watch.
                        Text(units.distance(meters: shoe.totalDistanceMeters, decimals: 0))
                            .monoFont(10, weight: .semibold)
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(.black.opacity(0.65), in: .capsule)
                            .padding(5)
                    }
                    .overlay(
                        shape.strokeBorder(theme.accent, lineWidth: 2.5)
                            .padding(-4)
                            .opacity(isSelected ? 1 : 0)
                    )
                    .opacity(isSelected ? 1 : 0.85)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 10, weight: .black))
                        .foregroundStyle(.white)
                        .frame(width: 20, height: 20)
                        .background(theme.accentSolid, in: .circle)
                        .overlay(Circle().strokeBorder(theme.ground, lineWidth: 1.5))
                        .offset(x: 5, y: 5)
                }
            }
            .padding(4)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(shoe.displayName), \(units.distance(meters: shoe.totalDistanceMeters))\(shoe.retired ? ", Retired" : "")")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityHint(isSelected ? "Removes this shoe from the run" : "Assigns this shoe to the run")
    }
}

// MARK: - Shoe Rotation section (Settings → Profile)

struct ShoesSection: View {
    let onAddShoe: () -> Void
    let onEditShoe: (Shoe) -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    @AppStorage("showShoeSiriTip") private var showSiriTip = true
    @State private var showRetired = false
    @State private var isReordering = false
    @State private var isSavingOrder = false
    @State private var pendingDelete: Shoe?
    @State private var photoOptionsShoe: Shoe?
    @State private var cameraShoe: Shoe?
    @State private var isPickingPhoto = false
    /// Kept after the picker closes: it dismisses before it delivers the picked photo.
    @State private var photoPickerShoe: Shoe?
    @State private var quickPickedItem: PhotosPickerItem?
    @State private var uploadingShoeIDs: Set<String> = []
    @State private var error: ErrorMessage?

    /// Cards are swiped for their actions and dragged into order. Before iOS 27 that only works in a
    /// `List`, so there they have buttons, and a sheet to reorder them in.
    private static let hasRowGestures = if #available(iOS 27, *) { true } else { false }

    private var activeShoes: [Shoe] { session.shoes.filter { !$0.retired } }
    /// Retired shoes leave the rotation: their own list, most recently retired first.
    private var retiredShoes: [Shoe] {
        session.shoes.filter(\.retired).sorted { ($0.retiredAt ?? $0.updatedAt) > ($1.retiredAt ?? $1.updatedAt) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Shoe Rotation")
                        .displayFont(18)
                        .foregroundStyle(SlopTheme.ink)
                    Text("\(activeShoes.count) active")
                        .monoFont(11, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }
                Spacer(minLength: 8)
                Button(action: onAddShoe) {
                    Label("Add Shoe", systemImage: "plus")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(12, weight: .bold)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 36)
                        .background(theme.accentSolid, in: .rect(cornerRadius: 10))
                }
                .buttonStyle(.plain)
            }

            if !activeShoes.isEmpty {
                SiriTipView(intent: LinkShoeToRunIntent(), isVisible: $showSiriTip)
            }

            if activeShoes.count > 1, !Self.hasRowGestures {
                Button {
                    isReordering = true
                } label: {
                    Label("Reorder", systemImage: "arrow.up.arrow.down")
                        .labelStyle(TightLabelStyle(iconColor: theme.accent))
                }
                .buttonStyle(OutlineButtonStyle(compact: true))
            }

            if activeShoes.isEmpty {
                emptyState
            } else {
                activeList
            }

            if !retiredShoes.isEmpty {
                retiredList
                    .padding(.top, 10)
            }
        }
        .padding(.top, 28)
        .overlay(alignment: .top) { Hairline() }
        .photosPicker(
            isPresented: $isPickingPhoto,
            selection: $quickPickedItem,
            matching: .images
        )
        .onChange(of: quickPickedItem) { _, item in
            guard let item, let target = photoPickerShoe else { return }
            quickPickedItem = nil
            photoPickerShoe = nil
            Task { await handleQuickLibraryPick(item, for: target) }
        }
        .fullScreenCover(item: $cameraShoe) { target in
            CameraCaptureView { captured in
                Task { await handleQuickCapturedImage(captured, for: target) }
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $isReordering) {
            ShoeReorderSheet()
        }
        .errorAlert($error)
    }

    @ViewBuilder
    private var activeList: some View {
        if #available(iOS 27, *) {
            VStack(spacing: 12) {
                ForEach(activeShoes) { shoe in
                    shoeCard(shoe)
                        .accessibilityActions { moveActions(shoe) }
                }
                .reorderable()
            }
            // One move at a time, so an earlier save's response can't undo a later move.
            .reorderContainer(for: Shoe.self, isEnabled: activeShoes.count > 1 && !isSavingOrder) { move in
                var ids = activeShoes.map(\.id).filter { !move.sources.contains($0) }
                let index = switch move.destination.position {
                case .before(let id): ids.firstIndex(of: id) ?? ids.endIndex
                case .end: ids.endIndex
                }
                ids.insert(contentsOf: move.sources, at: index)
                saveOrder(ids)
            }
        } else {
            VStack(spacing: 12) {
                ForEach(activeShoes) { shoeCard($0) }
            }
        }
    }

    /// Reordering without a drag, for VoiceOver.
    @ViewBuilder
    private func moveActions(_ shoe: Shoe) -> some View {
        let ids = activeShoes.map(\.id)
        if let index = ids.firstIndex(of: shoe.id), !isSavingOrder {
            if index > 0 {
                Button("Move Up") {
                    var next = ids
                    next.swapAt(index, index - 1)
                    saveOrder(next)
                }
            }
            if index < ids.count - 1 {
                Button("Move Down") {
                    var next = ids
                    next.swapAt(index, index + 1)
                    saveOrder(next)
                }
            }
        }
    }

    private func saveOrder(_ ids: [String]) {
        guard !isSavingOrder, ids != activeShoes.map(\.id) else { return }
        isSavingOrder = true
        Task {
            defer { isSavingOrder = false }
            await $error.capture("Couldn't reorder shoes") { try await session.reorderShoes(ids) }
        }
    }

    private var retiredList: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                withAnimation(.snappy) { showRetired.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .bold))
                        .rotationEffect(.degrees(showRetired ? 90 : 0))
                    Text("Retired")
                        .bodyFont(15, weight: .bold)
                        .foregroundStyle(SlopTheme.ink)
                    Text("\(retiredShoes.count)")
                        .monoFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }
                .foregroundStyle(SlopTheme.secondary)
                .frame(minHeight: 36)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(showRetired ? "Expanded" : "Collapsed")

            if showRetired {
                VStack(spacing: 12) {
                    ForEach(retiredShoes) { shoe in
                        shoeCard(shoe)
                    }
                }
            }
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                Image(systemName: "shoe.2.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(theme.accent)
                    .frame(width: 40, height: 40)
                    .background(theme.ground, in: .rect(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(SlopTheme.borderStrong))
                VStack(alignment: .leading, spacing: 2) {
                    Text(session.shoes.isEmpty ? "Track mileage across your shoes" : "All shoes are retired")
                        .bodyFont(14, weight: .bold)
                        .foregroundStyle(SlopTheme.ink)
                    Text(session.shoes.isEmpty
                         ? "Snap or upload a photo of each pair so you can tag runs with a single tap."
                         : "Add a new pair or restore a retired shoe to tag new runs.")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                }
            }
            Button(action: onAddShoe) {
                Label("Add Your First Shoe", systemImage: "plus")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(AccentButtonStyle())
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.panel.opacity(0.55), in: .rect(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(SlopTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
        )
    }

    private func shoeCard(_ shoe: Shoe) -> some View {
        let maxMeters = shoe.maxDistanceMeters ?? 0
        let hasMax = maxMeters > 0
        let rawPct = hasMax ? Int((shoe.totalDistanceMeters / maxMeters * 100).rounded()) : 0
        let fraction = hasMax ? min(1, max(0, shoe.totalDistanceMeters / maxMeters)) : 0
        let barFill: Color? = rawPct >= 100 ? Hue.rose.solidDark : rawPct >= 80 ? Hue.amber.solidDark : nil
        let remaining = hasMax ? max(0, maxMeters - shoe.totalDistanceMeters) : 0

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                // Not a `Menu`, which opens on a hold and would keep the photo from dragging the card.
                Button {
                    photoOptionsShoe = shoe
                } label: {
                    ZStack(alignment: .bottomTrailing) {
                        ShoeThumbnailView(shoe: shoe, size: .md)
                        if uploadingShoeIDs.contains(shoe.id) {
                            RoundedRectangle(cornerRadius: ShoeThumbnailView.Size.md.cornerRadius, style: .continuous)
                                .fill(.black.opacity(0.45))
                                .frame(width: ShoeThumbnailView.Size.md.dimensions.width, height: ShoeThumbnailView.Size.md.dimensions.height)
                                .overlay(ProgressView().tint(.white))
                        } else {
                            Image(systemName: "camera.fill")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 20, height: 20)
                                .background(theme.accentSolid, in: .circle)
                                .overlay(Circle().strokeBorder(theme.ground, lineWidth: 1.5))
                                .offset(x: 4, y: 4)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Change photo for \(shoe.displayName)")
                .confirmationDialog(
                    shoe.displayName,
                    isPresented: Binding(
                        get: { photoOptionsShoe?.id == shoe.id },
                        set: { if !$0 { photoOptionsShoe = nil } }
                    ),
                    titleVisibility: .visible
                ) {
                    if CameraAuthorization.isCameraAvailable {
                        Button("Take Photo") { Task { await openQuickCamera(for: shoe) } }
                    }
                    Button("Choose from Library") {
                        photoPickerShoe = shoe
                        isPickingPhoto = true
                    }
                    if shoe.hasImage {
                        Button("Remove Photo", role: .destructive) { Task { await removeQuickPhoto(for: shoe) } }
                    }
                    Button("Edit Shoe Details") { onEditShoe(shoe) }
                }

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        if let brand = shoe.brand?.nonEmpty, shoe.name.nonEmpty != nil {
                            Text(brand.uppercased())
                                .bodyFont(10, weight: .bold)
                                .tracking(0.5)
                                .foregroundStyle(SlopTheme.muted)
                        }
                        if shoe.retired {
                            Pill(
                                text: shoe.retiredAt.flatMap(DateFormatting.parseTimestamp).map {
                                    String(localized: "Retired \($0.formatted(.dateTime.month(.abbreviated).day()))")
                                } ?? String(localized: "Retired"),
                                hue: .stone
                            )
                        }
                    }

                    Text(shoe.displayName)
                        .displayFont(16)
                        .foregroundStyle(SlopTheme.ink)
                        .lineLimit(1)

                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(units.distance(meters: shoe.totalDistanceMeters))
                            .monoFont(16)
                            .foregroundStyle(SlopTheme.ink)
                        if hasMax {
                            Text("/ \(units.distance(meters: maxMeters))")
                                .monoFont(12, weight: .medium)
                                .foregroundStyle(SlopTheme.muted)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if hasMax {
                VStack(alignment: .leading, spacing: 4) {
                    SlopProgressBar(fraction: fraction, fill: barFill)
                    HStack {
                        if rawPct >= 100 {
                            Pill(text: "\(rawPct)% · Replace", hue: .rose, strong: true)
                        } else if rawPct >= 80 {
                            Pill(text: "\(rawPct)% · Nearing limit", hue: .amber, strong: true)
                        } else {
                            Text("\(rawPct)% used")
                                .monoFont(11, weight: .semibold)
                                .foregroundStyle(SlopTheme.muted)
                        }
                        Spacer()
                        if remaining > 0 {
                            Text("\(units.distance(meters: remaining)) left")
                                .monoFont(11, weight: .medium)
                                .foregroundStyle(SlopTheme.muted)
                        }
                    }
                }
            }

            Hairline()

            HStack(spacing: 4) {
                HStack(spacing: 0) {
                    Text(shoe.runsCount == 1 ? "1 run" : "\(shoe.runsCount) runs")
                        .monoFont(11, weight: .semibold)
                        .foregroundStyle(SlopTheme.secondary)
                    if shoe.initialDistanceMeters > 0 {
                        DotSeparator().bodyFont(11)
                        Text("+\(units.distance(meters: shoe.initialDistanceMeters)) prior")
                            .bodyFont(11)
                            .foregroundStyle(SlopTheme.muted)
                    }
                    if let lastUsed = shoe.lastUsedDate {
                        DotSeparator().bodyFont(11)
                        Text(DateFormatting.monthDay(lastUsed))
                            .bodyFont(11)
                            .foregroundStyle(SlopTheme.muted)
                    }
                }
                .lineLimit(1)

                Spacer(minLength: 4)

                if !Self.hasRowGestures {
                    Button {
                        onEditShoe(shoe)
                    } label: {
                        Image(systemName: "pencil")
                            .font(.system(size: 13))
                            .foregroundStyle(SlopTheme.secondary)
                            .frame(width: 32, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Edit \(shoe.displayName)")

                    Button {
                        toggleRetired(shoe)
                    } label: {
                        Image(systemName: shoe.retired ? "arrow.uturn.backward" : "archivebox")
                            .font(.system(size: 13))
                            .foregroundStyle(SlopTheme.secondary)
                            .frame(width: 32, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(shoe.retired ? "Restore \(shoe.displayName)" : "Retire \(shoe.displayName)")

                    Button {
                        pendingDelete = shoe
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 13))
                            .foregroundStyle(SlopTheme.faint)
                            .frame(width: 32, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Delete \(shoe.displayName)")
                }
            }

            if shoe.curationPending == true {
                Text("Filling in details from the photo…")
                    .bodyFont(11)
                    .foregroundStyle(SlopTheme.muted)
            }

            if let notes = shoe.notes?.nonEmpty {
                Text(notes)
                    .italic()
                    .bodyFont(11)
                    .foregroundStyle(SlopTheme.muted)
                    .lineLimit(2)
            }
        }
        .padding(14)
        .background(shoe.retired ? theme.panel.opacity(0.45) : theme.ground, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(SlopTheme.borderStrong))
        .opacity(shoe.retired ? 0.8 : 1)
        .modifier(ShoeCardActions(
            isRetired: shoe.retired,
            onEdit: { onEditShoe(shoe) },
            onToggleRetired: { toggleRetired(shoe) },
            onDelete: { pendingDelete = shoe }
        ))
        .confirmationDialog(
            "Delete \(shoe.displayName)?",
            isPresented: Binding(get: { pendingDelete?.id == shoe.id }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete Shoe", role: .destructive) {
                Task {
                    await $error.capture("Couldn't delete shoe") {
                        try await session.deleteShoe(shoe)
                    }
                }
            }
        } message: {
            Text("Permanently delete \(shoe.displayName) and its photo? Runs tagged with it will remain without a shoe. Use Retire to keep mileage history.")
        }
    }

    private func toggleRetired(_ shoe: Shoe) {
        Task {
            await $error.capture("Couldn't update shoe") { try await session.toggleRetireShoe(shoe) }
        }
    }

    private func openQuickCamera(for shoe: Shoe) async {
        await $error.capture("Camera unavailable") {
            try await CameraAuthorization.ensureAuthorized()
            cameraShoe = shoe
        }
    }

    private func handleQuickCapturedImage(_ image: UIImage, for shoe: Shoe) async {
        uploadingShoeIDs.insert(shoe.id)
        defer { uploadingShoeIDs.remove(shoe.id) }
        await $error.capture("Couldn't upload shoe photo") {
            let prepared = try await Task.detached(priority: .userInitiated) {
                try ShoeImageProcessor.prepareUpload(from: image)
            }.value
            try await session.uploadShoeImage(shoeID: shoe.id, jpegData: prepared.jpegData, preview: prepared.preview)
        }
    }

    private func handleQuickLibraryPick(_ item: PhotosPickerItem, for shoe: Shoe) async {
        uploadingShoeIDs.insert(shoe.id)
        defer { uploadingShoeIDs.remove(shoe.id) }
        await $error.capture("Couldn't upload shoe photo") {
            guard let rawData = try await item.loadTransferable(type: Data.self) else {
                throw ShoeImageProcessor.ImageError.unreadable
            }
            let prepared = try await Task.detached(priority: .userInitiated) {
                try ShoeImageProcessor.prepareUpload(from: rawData)
            }.value
            try await session.uploadShoeImage(shoeID: shoe.id, jpegData: prepared.jpegData, preview: prepared.preview)
        }
    }

    private func removeQuickPhoto(for shoe: Shoe) async {
        uploadingShoeIDs.insert(shoe.id)
        defer { uploadingShoeIDs.remove(shoe.id) }
        await $error.capture("Couldn't remove shoe photo") {
            try await session.deleteShoeImage(shoeID: shoe.id)
        }
    }
}

/// Swipe actions: Edit on the leading edge, where a full swipe opens it, and what takes a shoe out of
/// the rotation, Retire (or Restore) and Delete, on the trailing one. Holding a card drags it, so
/// there's no context menu.
private struct ShoeCardActions: ViewModifier {
    let isRetired: Bool
    let onEdit: () -> Void
    let onToggleRetired: () -> Void
    let onDelete: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 27, *) {
            content
                .contentShape([.interaction, .dragPreview], .rect(cornerRadius: 14))
                .swipeActions(edge: .leading) {
                    SwipeActionButton("Edit", systemImage: "pencil", action: onEdit).tint(.indigo)
                }
                .swipeActions {
                    // Not `role: .destructive`, which removes the card before the deletion is confirmed.
                    SwipeActionButton("Delete", systemImage: "trash", action: onDelete).tint(.red)
                    SwipeActionButton(
                        isRetired ? "Restore" : "Retire",
                        systemImage: isRetired ? "arrow.uturn.backward" : "archivebox",
                        action: onToggleRetired
                    )
                    .tint(.orange)
                }
        } else {
            content
        }
    }
}

// MARK: - Reorder Shoes Sheet

/// Drag active shoes into the order the run shoe picker shows them in, before iOS 27.
struct ShoeReorderSheet: View {
    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @Environment(\.dismiss) private var dismiss

    @State private var order: [Shoe] = []
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(order) { shoe in
                        HStack(spacing: 12) {
                            ShoeThumbnailView(shoe: shoe, size: .sm)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(shoe.displayName)
                                    .bodyFont(15, weight: .semibold)
                                    .foregroundStyle(SlopTheme.ink)
                                    .lineLimit(1)
                                Text(units.distance(meters: shoe.totalDistanceMeters))
                                    .monoFont(11, weight: .medium)
                                    .foregroundStyle(SlopTheme.muted)
                            }
                        }
                        .listRowBackground(theme.ground)
                    }
                    .onMove { order.move(fromOffsets: $0, toOffset: $1) }
                } footer: {
                    Text("Shoes appear in this order when you tag a run.")
                }
            }
            .environment(\.editMode, .constant(.active))
            .scrollContentBackground(.hidden)
            .slopScreenBackground()
            .navigationTitle("Reorder Shoes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await save() }
                    } label: {
                        if isSaving {
                            ProgressView()
                        } else {
                            Text("Done").bold()
                        }
                    }
                    .disabled(isSaving)
                }
            }
        }
        .onAppear { order = session.shoes.filter { !$0.retired } }
        .sensoryFeedback(.selection, trigger: order.map(\.id))
        .errorAlert($error)
    }

    private func save() async {
        let active = session.shoes.filter { !$0.retired }.map(\.id)
        let ids = order.map(\.id)
        guard ids != active else {
            dismiss()
            return
        }
        isSaving = true
        defer { isSaving = false }
        var saved = false
        await $error.capture("Couldn't reorder shoes") {
            try await session.reorderShoes(ids)
            saved = true
        }
        if saved { dismiss() }
    }
}

// MARK: - Add / Edit Shoe Sheet (with Take Photo & Choose Photo)

struct ShoeEditorSheet: View {
    let shoe: Shoe? // nil => Add Shoe

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var brand = ""
    @State private var initialDistance = ""
    @State private var maxDistance = ""
    @State private var notes = ""
    /// `#rrggbb`, or empty for none.
    @State private var accentColor = ""

    @State private var pendingImageDataURL: String?
    @State private var pendingPreview: UIImage?
    @State private var removeExistingImage = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var showingPhotoLibrary = false
    @State private var showingCamera = false
    @State private var processingPhoto = false

    @State private var isSaving = false
    @State private var error: ErrorMessage?
    @FocusState private var focusedField: Field?

    private enum Field: Hashable { case name, brand, initial, max, notes }

    private var maxPresets: [Int] {
        units.units == .mi ? [300, 400, 500] : [500, 650, 800]
    }

    private var hasDisplayedPhoto: Bool {
        pendingPreview != nil || (shoe?.hasImage == true && !removeExistingImage)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    photoSection

                    FieldLabel(String(localized: "Model / Nickname")) {
                        TextField("Pegasus 41", text: $name)
                            .textInputAutocapitalization(.words)
                            .focused($focusedField, equals: .name)
                            .slopField(focused: focusedField == .name)
                    }

                    FieldLabel(String(localized: "Brand")) {
                        TextField("Nike, Saucony, ASICS…", text: $brand)
                            .textInputAutocapitalization(.words)
                            .focused($focusedField, equals: .brand)
                            .slopField(focused: focusedField == .brand)
                    }

                    HStack(alignment: .top, spacing: 12) {
                        FieldLabel(String(localized: "Starting (\(units.unitLabel))")) {
                            TextField("0", text: $initialDistance)
                                .keyboardType(.decimalPad)
                                .focused($focusedField, equals: .initial)
                                .slopField(focused: focusedField == .initial)
                                .monoFont(16, weight: .regular)
                        }

                        FieldLabel(String(localized: "Lifespan (\(units.unitLabel))")) {
                            TextField(units.units == .mi ? "400" : "650", text: $maxDistance)
                                .keyboardType(.decimalPad)
                                .focused($focusedField, equals: .max)
                                .slopField(focused: focusedField == .max)
                                .monoFont(16, weight: .regular)
                        }
                    }

                    FlowLayout(spacing: 6, lineSpacing: 6) {
                        ForEach(maxPresets, id: \.self) { preset in
                            let selected = maxDistance.trimmingCharacters(in: .whitespaces) == String(preset)
                            Button("\(preset) \(units.unitLabel)") {
                                maxDistance = String(preset)
                            }
                            .monoFont(12, weight: .semibold)
                            .foregroundStyle(selected ? .white : SlopTheme.body)
                            .padding(.horizontal, 10)
                            .frame(minHeight: 32)
                            .background(selected ? theme.accentSolid : theme.panel, in: .rect(cornerRadius: 8))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8)
                                    .strokeBorder(selected ? .clear : SlopTheme.borderStrong)
                            )
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.top, -8)

                    FieldLabel(String(localized: "Notes")) {
                        TextField("Daily trainer, speed workouts, race day…", text: $notes)
                            .focused($focusedField, equals: .notes)
                            .slopField(focused: focusedField == .notes)
                    }

                    FieldLabel(String(localized: "Accent Color")) {
                        HStack(spacing: 12) {
                            ColorPicker("Accent Color", selection: accentSelection, supportsOpacity: false)
                                .labelsHidden()
                            if accentColor.isEmpty {
                                Text("None")
                                    .bodyFont(12)
                                    .foregroundStyle(SlopTheme.muted)
                            } else {
                                Button("Clear color") { accentColor = "" }
                                    .buttonStyle(GhostButtonStyle(color: SlopTheme.secondary))
                            }
                        }
                        .frame(minHeight: 40)
                    }

                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .slopScreenBackground()
            .navigationTitle(shoe == nil ? "Add Shoe" : "Edit Shoe")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await save() }
                    } label: {
                        if isSaving {
                            ProgressView()
                        } else {
                            Text(shoe == nil ? "Add" : "Save").bold()
                        }
                    }
                    .disabled(isSaving || processingPhoto)
                }
            }
        }
        .onAppear { hydrate() }
        .photosPicker(isPresented: $showingPhotoLibrary, selection: $selectedPhotoItem, matching: .images)
        .onChange(of: selectedPhotoItem) { _, item in
            guard let item else { return }
            selectedPhotoItem = nil
            Task { await loadPickedPhoto(item) }
        }
        .fullScreenCover(isPresented: $showingCamera) {
            CameraCaptureView { captured in
                Task { await processCapturedImage(captured) }
            }
            .ignoresSafeArea()
        }
        .errorAlert($error)
    }

    private var photoSection: some View {
        FieldLabel(String(localized: "Shoe Photo")) {
            HStack(spacing: 14) {
                ZStack {
                    ShoeThumbnailView(
                        shoe: removeExistingImage ? nil : shoe,
                        previewOverride: pendingPreview,
                        size: .lg
                    )
                    if processingPhoto {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(.black.opacity(0.45))
                            .frame(width: 96, height: 84)
                            .overlay(ProgressView().tint(.white))
                    }
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text(session.hasCoach ? "Your AI coach reads the photo to fill in the brand, model, notes and color you leave blank."
                        : "Makes your shoes easy to spot when you tag a run.")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)

                    HStack(spacing: 8) {
                        if CameraAuthorization.isCameraAvailable {
                            Button {
                                Task { await openCamera() }
                            } label: {
                                Label("Take Photo", systemImage: "camera.fill")
                                    .labelStyle(TightLabelStyle(iconColor: theme.accent))
                            }
                            .buttonStyle(OutlineButtonStyle(compact: true))
                            .disabled(processingPhoto || isSaving)
                        }

                        Button {
                            showingPhotoLibrary = true
                        } label: {
                            Label("Library", systemImage: "photo.on.rectangle")
                                .labelStyle(TightLabelStyle(iconColor: theme.accent))
                        }
                        .buttonStyle(OutlineButtonStyle(compact: true))
                        .disabled(processingPhoto || isSaving)
                    }

                    if hasDisplayedPhoto {
                        Button(role: .destructive) {
                            pendingPreview = nil
                            pendingImageDataURL = nil
                            if shoe?.hasImage == true { removeExistingImage = true }
                        } label: {
                            Label("Remove photo", systemImage: "trash")
                                .labelStyle(TightLabelStyle())
                        }
                        .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
                        .padding(.leading, -10)
                        .disabled(processingPhoto || isSaving)
                    }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(theme.panel.opacity(0.6), in: .rect(cornerRadius: 14))
            .overlay(
                RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(SlopTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
            )
        }
    }

    private func hydrate() {
        if let shoe {
            name = shoe.name
            brand = shoe.brand ?? ""
            initialDistance = shoe.initialDistanceMeters > 0 ? formatUnitNumber(shoe.initialDistanceMeters) : ""
            maxDistance = shoe.maxDistanceMeters.map { formatUnitNumber($0) } ?? ""
            notes = shoe.notes ?? ""
            accentColor = shoe.accentColor ?? ""
        } else {
            maxDistance = units.units == .mi ? "400" : "650"
        }
    }

    private var accentSelection: Binding<Color> {
        Binding(
            get: { UInt32(accentColor.dropFirst(), radix: 16).map { Color(hex: $0) } ?? Color(hex: 0xA8A29E) },
            set: { accentColor = UIColor($0).rgbHexString }
        )
    }

    private func formatUnitNumber(_ meters: Double) -> String {
        let value = (units.distanceValue(meters: meters) * 10).rounded() / 10
        if value.truncatingRemainder(dividingBy: 1) == 0 {
            return String(Int(value))
        }
        return String(format: "%.1f", value)
    }

    private func parseMeters(_ raw: String) -> Double? {
        Self.parseMeters(raw, units: units)
    }

    static func parseMeters(_ raw: String, units: UnitFormatter, locale: Locale = .current) -> Double? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let value = Double(trimmed), value.isFinite {
            return (value * units.metersPerUnit).rounded()
        }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .decimal
        formatter.isLenient = false
        if let number = formatter.number(from: trimmed) {
            let value = number.doubleValue
            if value.isFinite { return (value * units.metersPerUnit).rounded() }
        }
        // Accept a single decimal comma even when the locale uses a dot (e.g. decimal pad input).
        if trimmed.filter({ $0 == "," }).count == 1, !trimmed.contains("."),
           let value = Double(trimmed.replacingOccurrences(of: ",", with: ".")), value.isFinite {
            return (value * units.metersPerUnit).rounded()
        }
        return .nan
    }

    private func openCamera() async {
        await $error.capture("Camera unavailable") {
            try await CameraAuthorization.ensureAuthorized()
            showingCamera = true
        }
    }

    private func processCapturedImage(_ image: UIImage) async {
        processingPhoto = true
        defer { processingPhoto = false }
        await $error.capture("Couldn't prepare photo") {
            let prepared = try await Task.detached(priority: .userInitiated) {
                try ShoeImageProcessor.prepareUpload(from: image)
            }.value
            pendingPreview = prepared.preview
            pendingImageDataURL = prepared.dataURL
            removeExistingImage = false
        }
    }

    private func loadPickedPhoto(_ item: PhotosPickerItem) async {
        processingPhoto = true
        defer { processingPhoto = false }
        await $error.capture("Couldn't load photo") {
            guard let rawData = try await item.loadTransferable(type: Data.self) else {
                throw ShoeImageProcessor.ImageError.unreadable
            }
            let prepared = try await Task.detached(priority: .userInitiated) {
                try ShoeImageProcessor.prepareUpload(from: rawData)
            }.value
            pendingPreview = prepared.preview
            pendingImageDataURL = prepared.dataURL
            removeExistingImage = false
        }
    }

    private func save() async {
        let parsedInitial = parseMeters(initialDistance) ?? 0
        if parsedInitial.isNaN || parsedInitial < 0 {
            error = ErrorMessage(
                "Invalid mileage",
                APIError.server(status: 400, message: "Starting mileage must be 0 or greater.")
            )
            return
        }

        let parsedMax = parseMeters(maxDistance)
        if let parsedMax, parsedMax.isNaN || parsedMax <= 0 {
            error = ErrorMessage(
                "Invalid lifespan",
                APIError.server(status: 400, message: "Target lifespan must be greater than 0, or left blank.")
            )
            return
        }

        // The server may fill these in from the photo while the sheet is open: send only what the
        // athlete changed, so saving doesn't blank them again.
        func changed(_ value: String, _ original: String?) -> Bool {
            shoe == nil || value != (original ?? "")
        }
        let nameChanged = changed(name, shoe?.name), brandChanged = changed(brand, shoe?.brand)
        let notesChanged = changed(notes, shoe?.notes), accentChanged = changed(accentColor, shoe?.accentColor)
        let draft = ShoeDraft(
            name: nameChanged ? name.nonEmpty ?? "" : nil,
            brand: brandChanged ? brand.nonEmpty : nil,
            initialDistanceMeters: parsedInitial,
            maxDistanceMeters: parsedMax,
            clearMaxDistance: shoe != nil && parsedMax == nil,
            clearBrand: shoe != nil && brandChanged && brand.nonEmpty == nil,
            clearNotes: shoe != nil && notesChanged && notes.nonEmpty == nil,
            clearAccentColor: shoe != nil && accentChanged && accentColor.isEmpty,
            notes: notesChanged ? notes.nonEmpty : nil,
            accentColor: accentChanged ? accentColor.nonEmpty : nil,
            imageDataUrl: pendingImageDataURL,
            removeImage: removeExistingImage && pendingImageDataURL == nil ? true : nil
        )

        isSaving = true
        defer { isSaving = false }
        let capturedPreview = pendingPreview
        let previousIDs = Set(session.shoes.map(\.id))
        await $error.capture("Couldn't save shoe") {
            try await session.saveShoe(draft, id: shoe?.id)
            if let capturedPreview,
               let saved = session.shoes.first(where: { shoe != nil ? $0.id == shoe!.id : !previousIDs.contains($0.id) }) {
                session.shoeImages.prime(capturedPreview, for: saved.imageCacheKey)
            }
            dismiss()
        }
    }
}
