import CryptoKit
import Foundation
import Network
import Security

/// Native Apple Network.framework client for Solco Ultra Stream:
/// - TLS 1.3 pinned by SHA-256 certificate fingerprint
/// - TCP_NODELAY + serviceClass = .interactiveVideo (ECN/L4S)
/// - 256-bit one-time token authentication
/// - Video frames delivered natively to UltraVideoSurfaceRegistry without crossing the JS bridge
final class UltraClient {
    private let queue = DispatchQueue(label: "solco.ultra.net", qos: .userInteractive)
    private let connLock = NSLock()
    private let parser = UltraWire.StreamParser()
    private var connection: NWConnection?
    private var connectionGen: UInt64 = 0
    private var browser: NWBrowser?

    var onControlText: ((String) -> Void)?
    var onState: ((String) -> Void)?
    var onPeerDiscovered: ((String, String) -> Void)?

    private func currentConnection() -> NWConnection? {
        connLock.lock()
        let c = connection
        connLock.unlock()
        return c
    }

    private func setConnection(_ next: NWConnection?) -> NWConnection? {
        connLock.lock()
        let prev = connection
        connection = next
        connLock.unlock()
        return prev
    }

    func connect(host: String, port: UInt16, tokenHex: String, certSha256: String, preferHEVC: Bool) {
        guard let token = Data(hexString: tokenHex), token.count == UltraWire.tokenBytes else {
            onState?("failed")
            return
        }
        guard let nwPort = NWEndpoint.Port(rawValue: port) else {
            onState?("failed")
            return
        }

        queue.async { [weak self] in
            guard let self else { return }
            self.disconnectLocked()
            self.connectionGen &+= 1
            let gen = self.connectionGen

            let tlsOpts = NWProtocolTLS.Options()
            let expectedPin = certSha256.lowercased()
            sec_protocol_options_set_min_tls_protocol_version(tlsOpts.securityProtocolOptions, .TLSv13)
            sec_protocol_options_set_verify_block(tlsOpts.securityProtocolOptions, { _, trust, complete in
                let secTrust = sec_trust_copy_ref(trust).takeRetainedValue()
                guard let chain = SecTrustCopyCertificateChain(secTrust) as? [SecCertificate],
                      let leaf = chain.first else {
                    complete(false)
                    return
                }
                let der = SecCertificateCopyData(leaf) as Data
                let digest = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
                complete(digest == expectedPin)
            }, self.queue)

            let tcpOpts = NWProtocolTCP.Options()
            tcpOpts.noDelay = true
            tcpOpts.enableKeepalive = true
            tcpOpts.keepaliveIdle = 5

            let params = NWParameters(tls: tlsOpts, tcp: tcpOpts)
            params.serviceClass = .interactiveVideo

            let conn = NWConnection(host: NWEndpoint.Host(host), port: nwPort, using: params)
            _ = self.setConnection(conn)
            self.parser.reset()

            conn.stateUpdateHandler = { [weak self] state in
                guard let self, self.connectionGen == gen else { return }
                switch state {
                case .ready:
                    guard let auth = UltraWire.encodeAuth(token: token, hevc: preferHEVC) else {
                        self.disconnectLocked()
                        return
                    }
                    conn.send(content: auth, completion: .contentProcessed { [weak self] err in
                        guard let self, self.connectionGen == gen else { return }
                        if err != nil {
                            self.onState?("failed")
                            self.disconnectLocked()
                            return
                        }
                        self.onState?("connected")
                        UltraVideoSurfaceRegistry.shared.setKeyframeHandler { [weak self] in self?.requestKeyframe() }
                        UltraVideoSurfaceRegistry.shared.prepareForPlayback()
                        self.receiveNext(conn, gen: gen)
                    })
                case .waiting:
                    self.onState?("disconnected")
                case .failed:
                    self.onState?("failed")
                    self.disconnectLocked()
                case .cancelled:
                    self.onState?("closed")
                default:
                    break
                }
            }
            conn.start(queue: self.queue)
        }
    }

    func disconnect() {
        queue.async { [weak self] in
            self?.disconnectLocked()
        }
    }

    /// Must be called on `queue`.
    private func disconnectLocked() {
        connectionGen &+= 1
        let prev = setConnection(nil)
        prev?.stateUpdateHandler = nil
        prev?.cancel()
        parser.reset()
        UltraVideoSurfaceRegistry.shared.setKeyframeHandler(nil)
        UltraVideoSurfaceRegistry.shared.flush()
    }

    func sendControl(_ text: String) -> Bool {
        guard let conn = currentConnection(), let data = text.data(using: .utf8) else { return false }
        conn.send(content: UltraWire.encodeControl(data), completion: .idempotent)
        return true
    }

    func sendPointerBinary(_ data: Data) -> Bool {
        guard let conn = currentConnection() else { return false }
        conn.send(content: UltraWire.encodePointerBinary(data), completion: .idempotent)
        return true
    }

    func sendPointerMove(x: Double, y: Double, seq: Int) -> Bool {
        guard let conn = currentConnection() else { return false }
        let frame = UltraWire.encodePointerMoveFrame(x: Float(x), y: Float(y), seq: UInt32(truncatingIfNeeded: seq))
        conn.send(content: frame, completion: .idempotent)
        return true
    }

    func sendPointerScroll(dx: Double, dy: Double, phase: Int, momentum: Int, seq: Int) -> Bool {
        guard let conn = currentConnection() else { return false }
        let frame = UltraWire.encodePointerScrollFrame(
            dx: Float(dx),
            dy: Float(dy),
            phase: UInt8(clamping: phase),
            momentum: UInt8(clamping: momentum),
            seq: UInt32(truncatingIfNeeded: seq)
        )
        conn.send(content: frame, completion: .idempotent)
        return true
    }

    func requestKeyframe() {
        currentConnection()?.send(content: UltraWire.encodeKeyframeRequest(), completion: .idempotent)
    }

    func startBonjourDiscovery(serviceType: String = "_solco._tcp") {
        queue.async { [weak self] in
            guard let self else { return }
            self.browser?.cancel()
            self.browser = nil
            let desc = NWBrowser.Descriptor.bonjour(type: serviceType, domain: "local.")
            let params = NWParameters()
            params.includePeerToPeer = true
            let b = NWBrowser(for: desc, using: params)
            b.browseResultsChangedHandler = { [weak self] results, _ in
                for r in results {
                    if case let .service(name, type, _, _) = r.endpoint {
                        self?.onPeerDiscovered?(name, type)
                    }
                }
            }
            b.start(queue: self.queue)
            self.browser = b
        }
    }

    func stopBonjourDiscovery() {
        queue.async { [weak self] in
            self?.browser?.cancel()
            self?.browser = nil
        }
    }

    private func receiveNext(_ conn: NWConnection, gen: UInt64) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 262_144) { [weak self] data, _, isComplete, err in
            guard let self, self.connectionGen == gen else { return }
            if let data, !data.isEmpty {
                for frame in self.parser.append(data) {
                    switch frame {
                    case .video(let vf):
                        UltraVideoSurfaceRegistry.shared.deliver(vf)
                    case .control(let payload):
                        if let text = String(data: payload, encoding: .utf8) {
                            self.onControlText?(text)
                        }
                    case .pointerBinary, .keyframeRequest:
                        break
                    }
                }
            }
            if isComplete || err != nil {
                self.onState?("closed")
                self.disconnectLocked()
                return
            }
            self.receiveNext(conn, gen: gen)
        }
    }
}

private extension Data {
    init?(hexString: String) {
        let chars = Array(hexString)
        guard chars.count % 2 == 0 else { return nil }
        var out = Data(capacity: chars.count / 2)
        var i = 0
        while i < chars.count {
            guard let b = UInt8(String(chars[i..<(i + 2)]), radix: 16) else { return nil }
            out.append(b)
            i += 2
        }
        self = out
    }
}
