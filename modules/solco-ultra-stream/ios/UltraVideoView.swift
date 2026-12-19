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
    private var lastKeyframeRequestAt: CFTimeInterval = 0
    private var foregroundObserver: NSObjectProtocol?
    var onNeedsKeyframe: (() -> Void)?

    private static let keyframeThrottleSeconds: CFTimeInterval = 0.5

    public required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        displayLayer.videoGravity = .resizeAspect
        displayLayer.backgroundColor = UIColor.black.cgColor
        if #available(iOS 16.0, *) {
            displayLayer.preventsDisplaySleepDuringVideoPlayback = true
        }
        layer.addSublayer(displayLayer)
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: nil
        ) { [weak self] _ in
            self?.recoverFromForeground()
        }
        UltraVideoSurfaceRegistry.shared.register(self)
    }

    deinit {
        if let obs = foregroundObserver {
            NotificationCenter.default.removeObserver(obs)
        }
        UltraVideoSurfaceRegistry.shared.unregister(self)
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        displayLayer.frame = bounds
        CATransaction.commit()
    }

    /// Must be called on `renderQueue`.
    private func requestKeyframeThrottled() {
        let now = CACurrentMediaTime()
        guard now - lastKeyframeRequestAt >= Self.keyframeThrottleSeconds else { return }
        lastKeyframeRequestAt = now
        onNeedsKeyframe?()
    }

    func enqueue(_ frame: UltraWire.VideoFrame) {
        renderQueue.async { [weak self] in
            guard let self else { return }
            if self.displayLayer.status == .failed {
                self.displayLayer.flush()
                self.builder.reset()
                self.requestKeyframeThrottled()
            }
            guard let sb = self.builder.build(from: frame) else {
                // Non-keyframe arrived before any SPS/PPS/IDR (e.g. view mounted right after auth).
                if !frame.keyframe {
                    self.requestKeyframeThrottled()
                }
                return
            }
            if self.displayLayer.isReadyForMoreMediaData {
                self.displayLayer.enqueue(sb)
            }
        }
    }

    /// Warm up and sanitize the hardware display layer upon auth success before the first IDR arrives.
    func prepareForPlayback() {
        renderQueue.async { [weak self] in
            guard let self else { return }
            if self.displayLayer.status == .failed {
                self.displayLayer.flush()
            }
            self.builder.reset()
            self.lastKeyframeRequestAt = 0
            _ = self.displayLayer.isReadyForMoreMediaData
        }
    }

    private func recoverFromForeground() {
        renderQueue.async { [weak self] in
            guard let self else { return }
            if self.displayLayer.status == .failed {
                self.displayLayer.flush()
            }
            self.builder.reset()
            self.lastKeyframeRequestAt = 0
            self.requestKeyframeThrottled()
        }
    }

    func flush() {
        renderQueue.async { [weak self] in
            self?.displayLayer.flushAndRemoveImage()
            self?.builder.reset()
            self?.lastKeyframeRequestAt = 0
        }
    }
}

/// Lightweight registry connecting the active UltraClient directly to the mounted UltraVideoView.
final class UltraVideoSurfaceRegistry {
    static let shared = UltraVideoSurfaceRegistry()
    private let lock = NSLock()
    private weak var activeView: UltraVideoView?
    private var keyframeHandler: (() -> Void)?

    func register(_ view: UltraVideoView) {
        lock.lock()
        activeView = view
        view.onNeedsKeyframe = { [weak self] in
            self?.requestKeyframe()
        }
        let hasLiveHandler = keyframeHandler != nil
        lock.unlock()
        // If UltraClient already authenticated before the view mounted, warm up and ask for an immediate IDR.
        if hasLiveHandler {
            view.prepareForPlayback()
            requestKeyframe()
        }
    }

    func setKeyframeHandler(_ handler: (() -> Void)?) {
        lock.lock()
        keyframeHandler = handler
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

    func prepareForPlayback() {
        lock.lock()
        let v = activeView
        lock.unlock()
        v?.prepareForPlayback()
    }

    func requestKeyframe() {
        lock.lock()
        let handler = keyframeHandler
        lock.unlock()
        handler?()
    }

    func flush() {
        lock.lock()
        let v = activeView
        lock.unlock()
        v?.flush()
    }
}
