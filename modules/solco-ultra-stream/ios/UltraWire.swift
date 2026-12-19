import CoreMedia
import Foundation

/// Byte-for-byte Swift mirror of Go `internal/remotedesktop/ultra/frame.go`.
/// Handles Ultra binary framing and zero-copy Annex-B -> CMSampleBuffer conversion for H.264 and HEVC.
public enum UltraWire {
    public static let magic: UInt8 = 0x55 // 'U'

    public static let kindAuth: UInt8 = 0x01
    public static let kindVideo: UInt8 = 0x02
    public static let kindControl: UInt8 = 0x03
    public static let kindPointerBinary: UInt8 = 0x04
    public static let kindKeyframeRequest: UInt8 = 0x05

    public static let codecH264: UInt8 = 1
    public static let codecHEVC: UInt8 = 2

    public static let flagKeyframe: UInt8 = 1 << 0
    public static let flagHEVC: UInt8 = 1 << 1

    public static let tokenBytes = 32
    public static let videoHeaderLen = 20

    public struct VideoFrame {
        public let keyframe: Bool
        public let hevc: Bool
        public let captureID: UInt32
        public let ptsMicros: UInt64
        public let annexB: Data
    }

    public enum DecodedFrame {
        case video(VideoFrame)
        case control(Data)
        case pointerBinary(Data)
        case keyframeRequest
    }

    public static func encodeAuth(token: Data, hevc: Bool) -> Data? {
        guard token.count == tokenBytes else { return nil }
        var out = Data(capacity: 35)
        out.append(magic)
        out.append(kindAuth)
        out.append(token)
        out.append(hevc ? codecHEVC : codecH264)
        return out
    }

    public static func encodeControl(_ json: Data) -> Data {
        var out = Data(capacity: 6 + json.count)
        out.append(magic)
        out.append(kindControl)
        appendUInt32BE(&out, UInt32(json.count))
        out.append(json)
        return out
    }

    public static func encodePointerBinary(_ payload: Data) -> Data {
        var out = Data(capacity: 6 + payload.count)
        out.append(magic)
        out.append(kindPointerBinary)
        appendUInt32BE(&out, UInt32(payload.count))
        out.append(payload)
        return out
    }

    /// Zero-intermediate-allocation 20-byte Ultra frame (6-byte frame header + 14-byte binary pointer.move).
    public static func encodePointerMoveFrame(x: Float, y: Float, seq: UInt32) -> Data {
        var out = Data(capacity: 20)
        out.append(magic)
        out.append(kindPointerBinary)
        appendUInt32BE(&out, 14)
        out.append(0x50) // 'P'
        out.append(0x01) // move
        appendUInt32BE(&out, x.bitPattern)
        appendUInt32BE(&out, y.bitPattern)
        appendUInt32BE(&out, seq)
        return out
    }

    /// Zero-intermediate-allocation 22-byte Ultra frame (6-byte frame header + 16-byte binary pointer.scroll).
    public static func encodePointerScrollFrame(dx: Float, dy: Float, phase: UInt8, momentum: UInt8, seq: UInt32) -> Data {
        var out = Data(capacity: 22)
        out.append(magic)
        out.append(kindPointerBinary)
        appendUInt32BE(&out, 16)
        out.append(0x50) // 'P'
        out.append(0x02) // scroll
        appendUInt32BE(&out, dx.bitPattern)
        appendUInt32BE(&out, dy.bitPattern)
        out.append(phase)
        out.append(momentum)
        appendUInt32BE(&out, seq)
        return out
    }

    public static func encodeKeyframeRequest() -> Data {
        Data([magic, kindKeyframeRequest])
    }

    public static func encodeVideo(keyframe: Bool, hevc: Bool, captureID: UInt32, ptsMicros: UInt64, annexB: Data) -> Data {
        var out = Data(capacity: videoHeaderLen + annexB.count)
        out.append(magic)
        out.append(kindVideo)
        var flags: UInt8 = 0
        if keyframe { flags |= flagKeyframe }
        if hevc { flags |= flagHEVC }
        out.append(flags)
        out.append(0)
        appendUInt32BE(&out, captureID)
        appendUInt64BE(&out, ptsMicros)
        appendUInt32BE(&out, UInt32(annexB.count))
        out.append(annexB)
        return out
    }

    /// Incremental stream parser for TCP/NWConnection byte chunks.
    /// Uses a readOffset cursor for amortized O(1) framing without per-frame memmove.
    public final class StreamParser {
        private var buffer = Data()
        private var readOffset = 0

        public init() {}

        public func append(_ chunk: Data) -> [DecodedFrame] {
            buffer.append(chunk)
            var results: [DecodedFrame] = []
            while let frame = popOne() {
                results.append(frame)
            }
            compactIfNeeded()
            return results
        }

        public func reset() {
            buffer.removeAll(keepingCapacity: true)
            readOffset = 0
        }

        private func compactIfNeeded() {
            if readOffset == 0 { return }
            if readOffset >= buffer.count {
                buffer.removeAll(keepingCapacity: true)
                readOffset = 0
            } else if readOffset >= 65_536 && readOffset * 2 >= buffer.count {
                buffer.removeFirst(readOffset)
                readOffset = 0
            }
        }

        private func popOne() -> DecodedFrame? {
            let remaining = buffer.count - readOffset
            guard remaining >= 2 else { return nil }
            let start = buffer.startIndex + readOffset
            guard buffer[start] == UltraWire.magic else {
                buffer.removeAll(keepingCapacity: false)
                readOffset = 0
                return nil
            }
            let kind = buffer[start + 1]
            switch kind {
            case UltraWire.kindKeyframeRequest:
                readOffset += 2
                return .keyframeRequest

            case UltraWire.kindControl, UltraWire.kindPointerBinary:
                guard remaining >= 6 else { return nil }
                let len = Int(readUInt32BE(buffer, offset: readOffset + 2))
                guard remaining >= 6 + len else { return nil }
                let payload = buffer.subdata(in: (start + 6)..<(start + 6 + len))
                readOffset += 6 + len
                return kind == UltraWire.kindControl ? .control(payload) : .pointerBinary(payload)

            case UltraWire.kindVideo:
                guard remaining >= UltraWire.videoHeaderLen else { return nil }
                let flags = buffer[start + 2]
                let captureID = readUInt32BE(buffer, offset: readOffset + 4)
                let ptsMicros = readUInt64BE(buffer, offset: readOffset + 8)
                let len = Int(readUInt32BE(buffer, offset: readOffset + 16))
                guard remaining >= UltraWire.videoHeaderLen + len else { return nil }
                let payload = buffer.subdata(in: (start + UltraWire.videoHeaderLen)..<(start + UltraWire.videoHeaderLen + len))
                readOffset += UltraWire.videoHeaderLen + len
                return .video(VideoFrame(
                    keyframe: (flags & UltraWire.flagKeyframe) != 0,
                    hevc: (flags & UltraWire.flagHEVC) != 0,
                    captureID: captureID,
                    ptsMicros: ptsMicros,
                    annexB: payload
                ))

            default:
                buffer.removeAll(keepingCapacity: false)
                readOffset = 0
                return nil
            }
        }
    }

    /// Splits an Annex-B bitstream into raw NAL unit slices (excluding start codes).
    public static func splitAnnexBNALs(_ data: Data) -> [Data] {
        var nals: [Data] = []
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            let count = raw.count
            var i = 0
            var nalStart: Int? = nil
            while i < count {
                var scLen = 0
                if i + 3 < count && base[i] == 0 && base[i + 1] == 0 && base[i + 2] == 0 && base[i + 3] == 1 {
                    scLen = 4
                } else if i + 2 < count && base[i] == 0 && base[i + 1] == 0 && base[i + 2] == 1 {
                    scLen = 3
                }
                if scLen > 0 {
                    if let s = nalStart, i > s {
                        nals.append(Data(bytes: base.advanced(by: s), count: i - s))
                    }
                    i += scLen
                    nalStart = i
                } else {
                    i += 1
                }
            }
            if let s = nalStart, count > s {
                nals.append(Data(bytes: base.advanced(by: s), count: count - s))
            }
        }
        return nals
    }

    /// Stateful Annex-B -> CMSampleBuffer converter supporting both H.264 and HEVC hardware decode.
    public final class SampleBufferBuilder {
        private var formatDesc: CMVideoFormatDescription?
        private var currentHEVC: Bool?

        public init() {}

        public func reset() {
            formatDesc = nil
            currentHEVC = nil
        }

        public func build(from frame: VideoFrame) -> CMSampleBuffer? {
            if currentHEVC != frame.hevc {
                formatDesc = nil
                currentHEVC = frame.hevc
            }
            let nals = UltraWire.splitAnnexBNALs(frame.annexB)
            guard !nals.isEmpty else { return nil }

            var vps: Data?
            var sps: Data?
            var pps: Data?
            var sliceNALs: [Data] = []
            sliceNALs.reserveCapacity(nals.count)

            for nal in nals {
                guard let first = nal.first else { continue }
                if frame.hevc {
                    let t = (first >> 1) & 0x3F
                    if t == 32 { vps = nal }
                    else if t == 33 { sps = nal }
                    else if t == 34 { pps = nal }
                    else { sliceNALs.append(nal) }
                } else {
                    let t = first & 0x1F
                    if t == 7 { sps = nal }
                    else if t == 8 { pps = nal }
                    else { sliceNALs.append(nal) }
                }
            }

            if frame.hevc, let v = vps, let s = sps, let p = pps {
                formatDesc = makeHEVCFormatDescription(vps: v, sps: s, pps: p)
            } else if !frame.hevc, let s = sps, let p = pps {
                formatDesc = makeH264FormatDescription(sps: s, pps: p)
            }

            guard let fmt = formatDesc, !sliceNALs.isEmpty else { return nil }

            var totalBytes = 0
            for n in sliceNALs { totalBytes += 4 + n.count }
            var avcc = Data(capacity: totalBytes)
            for n in sliceNALs {
                appendUInt32BE(&avcc, UInt32(n.count))
                avcc.append(n)
            }

            var blockBuf: CMBlockBuffer?
            let allocStatus = CMBlockBufferCreateWithMemoryBlock(
                allocator: kCFAllocatorDefault,
                memoryBlock: nil,
                blockLength: avcc.count,
                blockAllocator: kCFAllocatorDefault,
                customBlockSource: nil,
                offsetToData: 0,
                dataLength: avcc.count,
                flags: 0,
                blockBufferOut: &blockBuf
            )
            guard allocStatus == kCMBlockBufferNoErr, let block = blockBuf else { return nil }
            let copyStatus = avcc.withUnsafeBytes { raw -> OSStatus in
                guard let base = raw.baseAddress else { return -1 }
                return CMBlockBufferReplaceDataBytes(with: base, blockBuffer: block, offsetIntoDestination: 0, dataLength: avcc.count)
            }
            guard copyStatus == kCMBlockBufferNoErr else { return nil }

            var timing = CMSampleTimingInfo(
                duration: .invalid,
                presentationTimeStamp: CMTime(value: Int64(frame.ptsMicros), timescale: 1_000_000),
                decodeTimeStamp: .invalid
            )
            var sampleSize = avcc.count
            var sampleBuf: CMSampleBuffer?
            let status = CMSampleBufferCreateReady(
                allocator: kCFAllocatorDefault,
                dataBuffer: block,
                formatDescription: fmt,
                sampleCount: 1,
                sampleTimingEntryCount: 1,
                sampleTimingArray: &timing,
                sampleSizeEntryCount: 1,
                sampleSizeArray: &sampleSize,
                sampleBufferOut: &sampleBuf
            )
            guard status == noErr, let sb = sampleBuf else { return nil }

            if let attachments = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: true) {
                let dict = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
                CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(), Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
                if !frame.keyframe {
                    CFDictionarySetValue(dict, Unmanaged.passUnretained(kCMSampleAttachmentKey_NotSync).toOpaque(), Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
                }
            }
            return sb
        }

        private func makeH264FormatDescription(sps: Data, pps: Data) -> CMVideoFormatDescription? {
            var desc: CMVideoFormatDescription?
            let status = sps.withUnsafeBytes { spsRaw in
                pps.withUnsafeBytes { ppsRaw -> OSStatus in
                    guard let sPtr = spsRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                          let pPtr = ppsRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return -1 }
                    var ptrs = [sPtr, pPtr]
                    var sizes = [sps.count, pps.count]
                    return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                        allocator: kCFAllocatorDefault,
                        parameterSetCount: 2,
                        parameterSetPointers: &ptrs,
                        parameterSetSizes: &sizes,
                        nalUnitHeaderLength: 4,
                        formatDescriptionOut: &desc
                    )
                }
            }
            return status == noErr ? desc : nil
        }

        private func makeHEVCFormatDescription(vps: Data, sps: Data, pps: Data) -> CMVideoFormatDescription? {
            var desc: CMVideoFormatDescription?
            let status = vps.withUnsafeBytes { vpsRaw in
                sps.withUnsafeBytes { spsRaw in
                    pps.withUnsafeBytes { ppsRaw -> OSStatus in
                        guard let vPtr = vpsRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                              let sPtr = spsRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                              let pPtr = ppsRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return -1 }
                        var ptrs = [vPtr, sPtr, pPtr]
                        var sizes = [vps.count, sps.count, pps.count]
                        return CMVideoFormatDescriptionCreateFromHEVCParameterSets(
                            allocator: kCFAllocatorDefault,
                            parameterSetCount: 3,
                            parameterSetPointers: &ptrs,
                            parameterSetSizes: &sizes,
                            nalUnitHeaderLength: 4,
                            extensions: nil,
                            formatDescriptionOut: &desc
                        )
                    }
                }
            }
            return status == noErr ? desc : nil
        }
    }

    private static func appendUInt32BE(_ data: inout Data, _ v: UInt32) {
        var be = v.bigEndian
        withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
    }

    private static func appendUInt64BE(_ data: inout Data, _ v: UInt64) {
        var be = v.bigEndian
        withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
    }

    private static func readUInt32BE(_ data: Data, offset: Int) -> UInt32 {
        let i = data.startIndex + offset
        return (UInt32(data[i]) << 24) | (UInt32(data[i + 1]) << 16) | (UInt32(data[i + 2]) << 8) | UInt32(data[i + 3])
    }

    private static func readUInt64BE(_ data: Data, offset: Int) -> UInt64 {
        let hi = UInt64(readUInt32BE(data, offset: offset))
        let lo = UInt64(readUInt32BE(data, offset: offset + 4))
        return (hi << 32) | lo
    }
}
