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

// 4. Zero-allocation scalar pointer.move & pointer.scroll frame encoding
let moveFrame = UltraWire.encodePointerMoveFrame(x: 0.25, y: 0.75, seq: 42)
assertEq(moveFrame.count, 20, "pointer move frame size")
let scrollFrame = UltraWire.encodePointerScrollFrame(dx: -4.0, dy: 12.0, phase: 2, momentum: 0, seq: 43)
assertEq(scrollFrame.count, 22, "pointer scroll frame size")
let ptrParser = UltraWire.StreamParser()
let ptrDecoded = ptrParser.append(moveFrame + scrollFrame)
assertEq(ptrDecoded.count, 2, "pointer decoded count")
if case let .pointerBinary(p) = ptrDecoded[0] {
    assertEq(p.count, 14, "pointer move payload length")
    assertEq(p[0], 0x50, "pointer magic")
    assertEq(p[1], 0x01, "pointer move tag")
} else {
    fputs("FAIL: expected pointerBinary move\n", stderr)
    exit(1)
}
if case let .pointerBinary(p) = ptrDecoded[1] {
    assertEq(p.count, 16, "pointer scroll payload length")
    assertEq(p[0], 0x50, "pointer magic")
    assertEq(p[1], 0x02, "pointer scroll tag")
    assertEq(p[10], 2, "pointer scroll phase")
    assertEq(p[11], 0, "pointer scroll momentum")
} else {
    fputs("FAIL: expected pointerBinary scroll\n", stderr)
    exit(1)
}

print("OK: SolcoUltraStream UltraWire tests passed")
