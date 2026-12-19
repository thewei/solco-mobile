import AVFoundation
import CoreMedia
import ExpoModulesCore
import UIKit

/// Hardware-accelerated zero-copy HEVC/H.264 display view backed by AVSampleBufferDisplayLayer.
/// Frames arrive directly from UltraClient on a high-priority native queue, bypassing the JS bridge.
public final class UltraVideoView: ExpoView {
    private let displayLayer = AVSampleBufferDisplayLayer()
    private let renderQueue = DispatchQueue(label: "solco.ultra.display", qos: .userInteractive)
    private let builder = UltraWire.SampleBufferBuilder()
    var onNeedsKeyframe: (() -> Void)?

    public required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        displayLayer.videoGravity = .resizeAspect
        displayLayer.backgroundColor = UIColor.black.cgColor
        if #available(iOS 16.0, *) {
            displayLayer.preventsDisplaySleepDuringVideoPlayback = true
        }
        layer.addSublayer(displayLayer)
        UltraVideoSurfaceRegistry.shared.register(self)
    }

    deinit {
        UltraVideoSurfaceRegistry.shared.unregister(self)
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        displayLayer.frame = bounds
        CATransaction.commit()
    }

    func enqueue(_ frame: UltraWire.VideoFrame) {
        renderQueue.async { [weak self] in
            guard let self else { return }
            if self.displayLayer.status == .failed {
                self.displayLayer.flush()
                self.builder.reset()
                self.onNeedsKeyframe?()
            }
            guard let sb = self.builder.build(from: frame) else { return }
            if self.displayLayer.isReadyForMoreMediaData {
                self.displayLayer.enqueue(sb)
            }
        }
    }

    func flush() {
        renderQueue.async { [weak self] in
            self?.displayLayer.flushAndRemoveImage()
            self?.builder.reset()
        }
    }
}

/// Lightweight registry connecting the active UltraClient directly to the mounted UltraVideoView.
final class UltraVideoSurfaceRegistry {
    static let shared = UltraVideoSurfaceRegistry()
    private let lock = NSLock()
    private weak var activeView: UltraVideoView?

    func register(_ view: UltraVideoView) {
        lock.lock()
        activeView = view
        lock.unlock()
    }

    func unregister(_ view: UltraVideoView) {
        lock.lock()
        if activeView === view { activeView = nil }
        lock.unlock()
    }

    func deliver(_ frame: UltraWire.VideoFrame) {
        lock.lock()
        let v = activeView
        lock.unlock()
        v?.enqueue(frame)
    }

    func flush() {
        lock.lock()
        let v = activeView
        lock.unlock()
        v?.flush()
    }
}
