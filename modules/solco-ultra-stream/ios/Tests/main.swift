import CoreMedia
import Foundation

func assertEq<T: Equatable>(_ a: T, _ b: T, _ msg: String) {
    if a != b {
        fputs("FAIL: \(msg) (got \(a), want \(b))\n", stderr)
        exit(1)
    }
}

// 1. Auth frame round-trip
let token = Data(repeating: 0xAB, count: 32)
guard let auth = UltraWire.encodeAuth(token: token, hevc: true) else {
    fputs("FAIL: encodeAuth returned nil\n", stderr)
    exit(1)
}
assertEq(auth.count, 35, "auth length")
assertEq(auth[0], 0x55, "magic")
assertEq(auth[1], 0x01, "kindAuth")
assertEq(auth[34], 2, "codecHEVC")

// 2. StreamParser fragmented video + control + keyframeRequest
let sampleAnnexB = Data([0, 0, 0, 1, 0x40, 0x01, 0x11, 0x22, 0, 0, 0, 1, 0x42, 0x01, 0x33, 0x44])
let videoBytes = UltraWire.encodeVideo(keyframe: true, hevc: true, captureID: 7, ptsMicros: 16_666, annexB: sampleAnnexB)
let ctrlBytes = UltraWire.encodeControl(Data("{\"type\":\"pong\",\"t\":99}".utf8))
let reqBytes = UltraWire.encodeKeyframeRequest()

var combined = Data()
combined.append(videoBytes)
combined.append(ctrlBytes)
combined.append(reqBytes)

let parser = UltraWire.StreamParser()
var decoded: [UltraWire.DecodedFrame] = []
// Feed 3 bytes at a time to stress fragmentation
var idx = 0
while idx < combined.count {
    let end = min(combined.count, idx + 3)
    decoded.append(contentsOf: parser.append(combined.subdata(in: idx..<end)))
    idx = end
}

assertEq(decoded.count, 3, "decoded frame count")
if case let .video(vf) = decoded[0] {
    assertEq(vf.keyframe, true, "video keyframe")
    assertEq(vf.hevc, true, "video hevc")
    assertEq(vf.captureID, 7, "video captureID")
    assertEq(vf.ptsMicros, 16_666, "video ptsMicros")
    assertEq(vf.annexB, sampleAnnexB, "video annexB payload")
} else {
    fputs("FAIL: frame 0 not video\n", stderr)
    exit(1)
}
if case let .control(c) = decoded[1] {
    assertEq(String(data: c, encoding: .utf8), "{\"type\":\"pong\",\"t\":99}", "control json")
} else {
    fputs("FAIL: frame 1 not control\n", stderr)
    exit(1)
}
if case .keyframeRequest = decoded[2] {
    // ok
} else {
    fputs("FAIL: frame 2 not keyframeRequest\n", stderr)
    exit(1)
}

// 3. Annex-B NAL splitting (3-byte and 4-byte start codes)
let nals = UltraWire.splitAnnexBNALs(sampleAnnexB)
assertEq(nals.count, 2, "annexB NAL count")
assertEq(nals[0], Data([0x40, 0x01, 0x11, 0x22]), "first NAL")
assertEq(nals[1], Data([0x42, 0x01, 0x33, 0x44]), "second NAL")

print("OK: SolcoUltraStream UltraWire tests passed")
