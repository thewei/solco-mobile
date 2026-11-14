import CryptoKit
import Foundation
import Security

// The iOS twin of PinnedClient.kt: pinned HTTPS requests and pinned WebSockets over URLSession.
// Foundation only (no Expo types) so `ios/Tests/run.sh` can compile and exercise it on the Mac.
//
// The only trust root is the leaf certificate's DER SHA-256 equal to the pairing link's pin: no chain, no
// system roots, no hostname check (the Host's certificate is self-signed and often addressed by IP).
// Redirects are never followed, cleartext never dials, and an unpinned fallback does not exist.

enum PinnedFailure: Error {
  /// The Host presented a certificate other than the one the pairing link named.
  case pinMismatch
  case invalidArgument(String)
  case transport(String)
}

enum Fingerprint {
  static func decode(_ hex: String) throws -> Data {
    guard hex.count == 64, hex.allSatisfy({ $0.isHexDigit }) else {
      throw PinnedFailure.invalidArgument("fingerprint must be 64 hex characters")
    }
    var data = Data(capacity: 32)
    var index = hex.startIndex
    for _ in 0..<32 {
      let next = hex.index(index, offsetBy: 2)
      data.append(UInt8(hex[index..<next], radix: 16)!)
      index = next
    }
    return data
  }

  static func sha256(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }
}

/// One task's trust decision and lifecycle callbacks. URLSession consults the *task* delegate (iOS 15+), so the
/// pin that applies and the "was it the pin that refused" flag are per request, never shared between callers.
final class PinnedTaskDelegate: NSObject, URLSessionTaskDelegate, URLSessionWebSocketDelegate, @unchecked Sendable {
  private let expected: Data
  private let lock = NSLock()
  private var refused = false

  var onOpen: (() -> Void)?
  var onClose: ((Int, String) -> Void)?
  var onComplete: ((Error?) -> Void)?

  init(expected: Data) { self.expected = expected }

  var pinMismatch: Bool {
    lock.lock(); defer { lock.unlock() }
    return refused
  }

  private func refuse() {
    lock.lock(); refused = true; lock.unlock()
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    // Server trust is the only challenge answered; client certificates and passwords are never offered.
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else {
      refuse()
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    if Fingerprint.sha256(SecCertificateCopyData(leaf) as Data) == expected {
      completionHandler(.useCredential, URLCredential(trust: trust))
    } else {
      refuse()
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }

  /// A redirect would carry the token elsewhere: hand the 3xx back to the caller instead.
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  /// The task is over, whatever the reason. A handshake the pin refused never reaches `receive`, so this is the
  /// one signal every ending produces.
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    onComplete?(error)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    onOpen?()
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    onClose?(closeCode.rawValue, reason.flatMap { String(data: $0, encoding: .utf8) } ?? "")
  }
}

/// One open pinned WebSocket. `emit` receives "open" / "text" / "binary" / "closed" / "failed" events with
/// the wire's field names, and a socket delivers exactly one terminal event ("closed" or "failed").
final class PinnedSocket: @unchecked Sendable {
  private let task: URLSessionWebSocketTask
  private let delegate: PinnedTaskDelegate
  private let emit: (String, [String: Any]) -> Void
  private let lock = NSLock()
  private var finished = false
  private var localClose: (Int, String)?
  private var pinger: Task<Void, Never>?

  init(task: URLSessionWebSocketTask, delegate: PinnedTaskDelegate, emit: @escaping (String, [String: Any]) -> Void) {
    self.task = task
    self.delegate = delegate
    self.emit = emit
  }

  func start() {
    delegate.onOpen = { [weak self] in self?.emit("open", [:]) }
    delegate.onClose = { [weak self] code, reason in self?.deliverClosed(code, reason) }
    delegate.onComplete = { [weak self] error in self?.receiveFailed(error ?? URLError(.networkConnectionLost)) }
    task.resume()
    receiveNext()
    // OkHttp pings every 20 s; so do we, which keeps NAT mappings alive and notices a dead path.
    pinger = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 20_000_000_000)
        guard let self, !self.isFinished else { return }
        self.task.sendPing { error in
          if error != nil { self.task.cancel() }
        }
      }
    }
  }

  private var isFinished: Bool {
    lock.lock(); defer { lock.unlock() }
    return finished
  }

  /// True exactly once: the caller that gets it delivers the terminal event.
  private func finishOnce() -> Bool {
    lock.lock(); defer { lock.unlock() }
    if finished { return false }
    finished = true
    pinger?.cancel()
    return true
  }

  private func deliverClosed(_ code: Int, _ reason: String) {
    guard finishOnce() else { return }
    emit("closed", ["code": code, "reason": reason])
  }

  private func receiveNext() {
    task.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(.string(let text)):
        self.emit("text", ["data": text])
        self.receiveNext()
      case .success(.data(let data)):
        self.emit("binary", ["data": data.base64EncodedString()])
        self.receiveNext()
      case .success:
        self.receiveNext()
      case .failure(let error):
        self.receiveFailed(error)
      }
    }
  }

  private func receiveFailed(_ error: Error) {
    lock.lock(); let local = localClose; lock.unlock()
    // A close frame (either side's) ends the stream with an error from receive(): that is a close, not a failure.
    if let local {
      deliverClosed(local.0, local.1)
      return
    }
    if task.closeCode != .invalid {
      deliverClosed(task.closeCode.rawValue, task.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? "")
      return
    }
    guard finishOnce() else { return }
    emit(
      "failed",
      [
        "message": error.localizedDescription,
        "pinMismatch": delegate.pinMismatch,
        "status": (task.response as? HTTPURLResponse)?.statusCode ?? 0,
      ])
  }

  func sendText(_ text: String) {
    task.send(.string(text)) { _ in }
  }

  func sendBinary(_ data: Data) {
    task.send(.data(data)) { _ in }
  }

  func close(code: Int, reason: String) {
    lock.lock(); localClose = (code, reason); lock.unlock()
    task.cancel(
      with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure,
      reason: reason.isEmpty ? nil : Data(reason.utf8))
  }

  func cancel() { task.cancel() }
}

final class PinnedClient: @unchecked Sendable {
  struct Response {
    let status: Int
    let headers: [String: String]
    let body: String
  }

  static let maxBodyBytes = 4 * 1024 * 1024
  /// Above the Host's own 150 s launch budget, so the Host's verdict is what the user reads.
  static let maxRequestMs = 170_000
  private static let methods: Set<String> = ["GET", "POST", "PUT", "PATCH", "DELETE"]
  static let maxMessageBytes = 8 * 1024 * 1024

  private struct SessionKey: Hashable {
    let fingerprint: String
    let directNoProxy: Bool
  }

  private let lock = NSLock()
  private var sessions: [SessionKey: URLSession] = [:]

  // One session per (pin, directNoProxy) so connections pool across requests; sessions never share sockets.
  private func session(fingerprint: String, host: String) -> URLSession {
    let key = SessionKey(fingerprint: fingerprint.lowercased(), directNoProxy: Self.isDirectBypassHost(host))
    lock.lock(); defer { lock.unlock() }
    if let existing = sessions[key] { return existing }
    let config = URLSessionConfiguration.ephemeral
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.timeoutIntervalForResource = TimeInterval(Self.maxRequestMs / 1000 + 10)
    // An empty proxy dictionary dials the kernel route: a phone VPN's local HTTP proxy never sees a LAN/Tailscale host.
    if key.directNoProxy { config.connectionProxyDictionary = [:] }
    let made = URLSession(configuration: config)
    sessions[key] = made
    return made
  }

  /// Drop pooled sockets (e.g. after a phone network switch) so the next dial opens fresh; calls in flight finish.
  func resetConnections() {
    lock.lock()
    let old = Array(sessions.values)
    sessions.removeAll()
    lock.unlock()
    old.forEach { $0.finishTasksAndInvalidate() }
  }

  /// One pinned HTTPS call. Redirects are never followed: a redirect would carry the token elsewhere.
  func request(
    url: String, method: String, headers: [String: String], body: String?, fingerprint: String, timeoutMs: Int
  ) async throws -> Response {
    guard url.hasPrefix("https://"), let target = URL(string: url) else {
      throw PinnedFailure.invalidArgument("only https:// is allowed")
    }
    let verb = method.uppercased()
    guard Self.methods.contains(verb) else { throw PinnedFailure.invalidArgument("unsupported method \(method)") }
    let delegate = PinnedTaskDelegate(expected: try Fingerprint.decode(fingerprint))

    var request = URLRequest(url: target)
    request.httpMethod = verb
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    if !(verb == "GET" || (verb == "DELETE" && body == nil)) { request.httpBody = Data((body ?? "").utf8) }
    let budgetMs = min(max(timeoutMs, 1_000), Self.maxRequestMs)
    request.timeoutInterval = TimeInterval(budgetMs) / 1000

    let http = session(fingerprint: fingerprint, host: target.host ?? "")
    // URLRequest.timeoutInterval is an idle timeout; the budget is a total one, as OkHttp's callTimeout is.
    let work = Task { try await http.data(for: request, delegate: delegate) }
    let timedOut = Flag()
    let watchdog = Task {
      try await Task.sleep(nanoseconds: UInt64(budgetMs) * 1_000_000)
      timedOut.set()
      work.cancel()
    }
    defer { watchdog.cancel() }

    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await work.value
    } catch {
      if delegate.pinMismatch { throw PinnedFailure.pinMismatch }
      if timedOut.isSet { throw PinnedFailure.transport("request timed out after \(budgetMs) ms") }
      throw PinnedFailure.transport(error.localizedDescription)
    }
    guard let reply = response as? HTTPURLResponse else { throw PinnedFailure.transport("not an HTTP response") }
    guard data.count <= Self.maxBodyBytes else {
      throw PinnedFailure.transport("response larger than \(Self.maxBodyBytes) bytes")
    }
    var out: [String: String] = [:]
    for (name, value) in reply.allHeaderFields {
      if let name = name as? String, let value = value as? String { out[name.lowercased()] = value }
    }
    return Response(status: reply.statusCode, headers: out, body: String(decoding: data, as: UTF8.self))
  }

  /// A pinned `wss://` socket; the subprotocol list carries the bearer pair.
  func openSocket(
    url: String, protocols: [String], fingerprint: String, emit: @escaping (String, [String: Any]) -> Void
  ) throws -> PinnedSocket {
    guard url.hasPrefix("wss://"), let target = URL(string: url) else {
      throw PinnedFailure.invalidArgument("only wss:// is allowed")
    }
    let delegate = PinnedTaskDelegate(expected: try Fingerprint.decode(fingerprint))
    let http = session(fingerprint: fingerprint, host: target.host ?? "")
    let task = protocols.isEmpty ? http.webSocketTask(with: target) : http.webSocketTask(with: target, protocols: protocols)
    task.maximumMessageSize = Self.maxMessageBytes
    task.delegate = delegate
    let socket = PinnedSocket(task: task, delegate: delegate, emit: emit)
    socket.start()
    return socket
  }

  /// Private LAN, loopback, link-local and Tailscale (100.64.0.0/10, fd7a:115c:a1e0::/48) literal hosts must dial
  /// kernel routes directly, never through a phone VPN app's local HTTP proxy.
  static func isDirectBypassHost(_ host: String) -> Bool {
    let clean = host.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
    if clean.isEmpty { return false }
    if clean == "localhost" || clean.hasSuffix(".local") || clean == "::1" { return true }
    let parts = clean.split(separator: ".", omittingEmptySubsequences: false)
    if parts.count == 4, parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isASCII) && $0.allSatisfy(\.isNumber) }) {
      let n = parts.compactMap { Int($0) }
      guard n.count == 4, n.allSatisfy({ $0 <= 255 }) else { return false }
      let (a, b) = (n[0], n[1])
      return a == 127 || a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168)
        || (a == 169 && b == 254) || (a == 100 && (64...127).contains(b))
    }
    if clean.contains(":") {
      let prefixes = ["fc", "fd", "fe8", "fe9", "fea", "feb"]
      if prefixes.contains(where: { clean.hasPrefix($0) }) { return true }
      if clean.hasPrefix("::ffff:") { return isDirectBypassHost(String(clean.dropFirst("::ffff:".count))) }
    }
    return false
  }
}

private final class Flag: @unchecked Sendable {
  private let lock = NSLock()
  private var value = false
  func set() { lock.lock(); value = true; lock.unlock() }
  var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
}
