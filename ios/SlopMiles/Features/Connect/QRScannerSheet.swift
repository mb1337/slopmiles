import AVFoundation
import SwiftUI
import UIKit

/// Camera sheet for scanning a SlopMiles mobile pairing QR code (`slopmiles://pair?...`).
struct QRScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.slop) private var theme

    let onScan: (PairingPayload) -> Void

    @State private var cameraState: CameraState = .checking
    @State private var controller = CameraCaptureController()
    @State private var torchOn = false
    @State private var hasTorch = false
    @State private var invalidMessage: String?

    private enum CameraState {
        case checking
        case ready
        case denied
        case unavailable
    }

    var body: some View {
        ZStack {
            switch cameraState {
            case .ready:
                cameraView
            case .checking:
                Color.black.ignoresSafeArea()
                ProgressView()
                    .tint(.white)
            case .denied:
                deniedView
            case .unavailable:
                unavailableView
            }
        }
        .task {
            await prepareCamera()
        }
        .onDisappear {
            controller.stop()
        }
    }

    // MARK: - Camera viewfinder

    private var cameraView: some View {
        ZStack {
            CameraPreviewView(session: controller.session)
                .ignoresSafeArea()

            ViewfinderMask(accent: theme.accent)
                .ignoresSafeArea()

            VStack {
                topBar
                Spacer()
                bottomPrompt
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 28)
        }
    }

    private var topBar: some View {
        HStack {
            Button {
                dismiss()
            } label: {
                Text("Cancel")
                    .bodyFont(14, weight: .bold)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.black.opacity(0.55), in: .capsule)
            }
            .buttonStyle(.plain)

            Spacer()

            if hasTorch {
                Button {
                    torchOn = controller.toggleTorch()
                } label: {
                    Image(systemName: torchOn ? "flashlight.on.fill" : "flashlight.off.fill")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(torchOn ? theme.accent : .white)
                        .frame(width: 40, height: 40)
                        .background(.black.opacity(0.55), in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(torchOn ? "Turn off flashlight" : "Turn on flashlight")
            }
        }
    }

    private var bottomPrompt: some View {
        VStack(spacing: 8) {
            if let invalidMessage {
                Label(invalidMessage, systemImage: "exclamationmark.triangle.fill")
                    .labelStyle(TightLabelStyle(iconColor: Color(hex: Hue.rose.c400)))
                    .bodyFont(12, weight: .semibold)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.black.opacity(0.75), in: .rect(cornerRadius: 12))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(Color(hex: Hue.rose.c400).opacity(0.6), lineWidth: 1)
                    )
            } else {
                VStack(spacing: 4) {
                    Text("Scan Pairing QR Code")
                        .displayFont(17)
                        .foregroundStyle(.white)
                    Text("In SlopMiles web, open Settings → Connection → Pair Mobile App, or run `npm run auth:link`.")
                        .bodyFont(12)
                        .foregroundStyle(.white.opacity(0.82))
                        .multilineTextAlignment(.center)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(.black.opacity(0.62), in: .rect(cornerRadius: 14))
            }
        }
        .frame(maxWidth: 360)
    }

    // MARK: - Fallback states

    private var deniedView: some View {
        VStack(spacing: 16) {
            Image(systemName: "camera.fill")
                .font(.system(size: 36))
                .foregroundStyle(theme.accent)
            Text("Camera Access Needed")
                .displayFont(20)
            Text("Allow camera access in Settings so SlopMiles can scan your server’s pairing QR code.")
                .bodyFont(14)
                .foregroundStyle(SlopTheme.secondary)
                .multilineTextAlignment(.center)
            HStack(spacing: 12) {
                Button("Cancel") { dismiss() }
                    .buttonStyle(OutlineButtonStyle())
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                }
                .buttonStyle(AccentButtonStyle(fullWidth: false))
            }
            .padding(.top, 4)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .slopScreenBackground()
    }

    private var unavailableView: some View {
        VStack(spacing: 16) {
            Image(systemName: "qrcode.viewfinder")
                .font(.system(size: 36))
                .foregroundStyle(theme.accent)
            Text("Camera Unavailable")
                .displayFont(20)
            Text("This device doesn’t have a camera available for scanning. Enter your server address and code manually instead.")
                .bodyFont(14)
                .foregroundStyle(SlopTheme.secondary)
                .multilineTextAlignment(.center)
            Button("Close") { dismiss() }
                .buttonStyle(AccentButtonStyle(fullWidth: false))
                .padding(.top, 4)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .slopScreenBackground()
    }

    // MARK: - Lifecycle

    private func prepareCamera() async {
        guard AVCaptureDevice.default(for: .video) != nil else {
            cameraState = .unavailable
            return
        }

        let status = AVCaptureDevice.authorizationStatus(for: .video)
        let granted: Bool
        switch status {
        case .authorized:
            granted = true
        case .notDetermined:
            granted = await AVCaptureDevice.requestAccess(for: .video)
        case .denied, .restricted:
            granted = false
        @unknown default:
            granted = false
        }

        guard granted else {
            cameraState = .denied
            return
        }

        let configured = await controller.configureAndStart { rawValue in
            handleScannedString(rawValue)
        }
        if configured.ready {
            hasTorch = configured.hasTorch
            cameraState = .ready
        } else {
            cameraState = .unavailable
        }
    }

    private func handleScannedString(_ rawValue: String) {
        if let payload = PairingPayload.parse(rawValue) {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            controller.stop()
            onScan(payload)
            dismiss()
        } else {
            invalidMessage = String(localized: "Not a SlopMiles pairing QR code. Open Settings → Connection → Pair Mobile App on your server.")
        }
    }
}

// MARK: - Viewfinder overlay

private struct ViewfinderMask: View {
    let accent: Color

    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width * 0.68, 270)
            let rect = CGRect(
                x: (proxy.size.width - side) / 2,
                y: (proxy.size.height - side) / 2 - 20,
                width: side,
                height: side
            )
            ZStack {
                Path { path in
                    path.addRect(CGRect(origin: .zero, size: proxy.size))
                    path.addRoundedRect(in: rect, cornerSize: CGSize(width: 20, height: 20))
                }
                .fill(Color.black.opacity(0.55), style: FillStyle(eoFill: true))

                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(accent, lineWidth: 3)
                    .frame(width: rect.width, height: rect.height)
                    .position(x: rect.midX, y: rect.midY)
            }
        }
        .allowsHitTesting(false)
    }
}

// MARK: - AVFoundation bridge

private nonisolated final class CameraCaptureController: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
    let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "app.slopmiles.qr-scanner")
    private var device: AVCaptureDevice?
    private var onCode: (@MainActor @Sendable (String) -> Void)?
    private var isConfigured = false
    private var lastRejectedValue: String?
    private var lastRejectedAt: Date = .distantPast
    private var didDeliverValid = false

    func configureAndStart(
        onCode: @escaping @MainActor @Sendable (String) -> Void
    ) async -> (ready: Bool, hasTorch: Bool) {
        await withCheckedContinuation { continuation in
            queue.async {
                self.onCode = onCode
                self.didDeliverValid = false
                self.lastRejectedValue = nil

                if !self.isConfigured {
                    guard let videoDevice = AVCaptureDevice.default(for: .video),
                          let input = try? AVCaptureDeviceInput(device: videoDevice),
                          self.session.canAddInput(input)
                    else {
                        continuation.resume(returning: (false, false))
                        return
                    }
                    self.device = videoDevice
                    self.session.beginConfiguration()
                    self.session.addInput(input)

                    let output = AVCaptureMetadataOutput()
                    guard self.session.canAddOutput(output) else {
                        self.session.commitConfiguration()
                        continuation.resume(returning: (false, false))
                        return
                    }
                    self.session.addOutput(output)
                    output.setMetadataObjectsDelegate(self, queue: self.queue)
                    if output.availableMetadataObjectTypes.contains(.qr) {
                        output.metadataObjectTypes = [.qr]
                    }
                    self.session.commitConfiguration()
                    self.isConfigured = true
                }

                if !self.session.isRunning {
                    self.session.startRunning()
                }
                let hasTorch = self.device?.hasTorch == true
                continuation.resume(returning: (true, hasTorch))
            }
        }
    }

    func stop() {
        queue.async {
            if let device = self.device, device.hasTorch, device.torchMode != .off {
                try? device.lockForConfiguration()
                device.torchMode = .off
                device.unlockForConfiguration()
            }
            if self.session.isRunning {
                self.session.stopRunning()
            }
        }
    }

    func toggleTorch() -> Bool {
        queue.sync {
            guard let device = self.device, device.hasTorch else { return false }
            let nextOn = device.torchMode == .off
            do {
                try device.lockForConfiguration()
                device.torchMode = nextOn ? .on : .off
                device.unlockForConfiguration()
                return nextOn
            } catch {
                return false
            }
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !didDeliverValid else { return }
        guard let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              readable.type == .qr,
              let value = readable.stringValue,
              !value.isEmpty
        else { return }

        if PairingPayload.parse(value) != nil {
            didDeliverValid = true
            let callback = onCode
            Task { @MainActor in callback?(value) }
        } else {
            let now = Date()
            if value == lastRejectedValue && now.timeIntervalSince(lastRejectedAt) < 2.0 {
                return
            }
            lastRejectedValue = value
            lastRejectedAt = now
            let callback = onCode
            Task { @MainActor in callback?(value) }
        }
    }
}

private struct CameraPreviewView: UIViewRepresentable {
    let session: AVCaptureSession

    func makeUIView(context: Context) -> PreviewLayerView {
        let view = PreviewLayerView()
        view.previewLayer.session = session
        view.previewLayer.videoGravity = .resizeAspectFill
        view.keepLevel()
        return view
    }

    func updateUIView(_ uiView: PreviewLayerView, context: Context) {
        if uiView.previewLayer.session !== session {
            uiView.previewLayer.session = session
        }
    }

    final class PreviewLayerView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
        private var rotation: AVCaptureDevice.RotationCoordinator?
        private var rotationObservation: NSKeyValueObservation?

        /// Turns the picture with the device: the preview layer alone stays portrait, so it would be
        /// sideways on an iPad (or an iPhone) held in landscape.
        func keepLevel() {
            guard let input = previewLayer.session?.inputs.first as? AVCaptureDeviceInput else { return }
            let coordinator = AVCaptureDevice.RotationCoordinator(device: input.device, previewLayer: previewLayer)
            rotation = coordinator
            // The coordinator delivers changes on the main queue.
            rotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.initial, .new]) { [weak self] coordinator, _ in
                let angle = coordinator.videoRotationAngleForHorizonLevelPreview
                MainActor.assumeIsolated {
                    guard let connection = self?.previewLayer.connection, connection.isVideoRotationAngleSupported(angle) else { return }
                    connection.videoRotationAngle = angle
                }
            }
        }
    }
}
