import ExpoModulesCore
import Foundation

/// Thin Expo glue over `PinnedClient`. Everything the JS side may do is here and nothing else:
/// pinned HTTPS requests and pinned WebSockets, identified by caller-chosen socket ids.
public class SolcoPinnedTransportModule: Module {
  private let client = PinnedClient()
  private let lock = NSLock()
  private var sockets: [String: PinnedSocket] = [:]

  public func definition() -> ModuleDefinition {
    Name("SolcoPinnedTransport")

    Events("onSocketEvent")

    AsyncFunction("request") {
      (url: String, method: String, headers: [String: String], body: String?, fingerprint: String, timeoutMs: Int) async throws -> [String: Any] in
      do {
        let response = try await self.client.request(
          url: url, method: method, headers: headers, body: body, fingerprint: fingerprint, timeoutMs: timeoutMs)
        return ["status": response.status, "headers": response.headers, "body": response.body]
      } catch {
        throw Self.coded(error)
      }
    }

    Function("openSocket") { (id: String, url: String, protocols: [String], fingerprint: String) throws in
      self.lock.lock()
      let taken = self.sockets[id] != nil
      self.lock.unlock()
      if taken { throw Self.coded(PinnedFailure.invalidArgument("socket id already in use")) }
      do {
        let socket = try self.client.openSocket(url: url, protocols: protocols, fingerprint: fingerprint) {
          [weak self] type, fields in
          guard let self else { return }
          // A socket delivers one terminal event; once it is out the id is free again.
          if type == "closed" || type == "failed" {
            self.lock.lock(); self.sockets[id] = nil; self.lock.unlock()
          }
          self.sendEvent("onSocketEvent", ["id": id, "type": type].merging(fields) { current, _ in current })
        }
        self.lock.lock(); self.sockets[id] = socket; self.lock.unlock()
      } catch {
        throw Self.coded(error)
      }
    }

    Function("sendText") { (id: String, text: String) throws in
      try self.socket(id).sendText(text)
    }

    Function("sendBinary") { (id: String, base64: String) throws in
      guard let data = Data(base64Encoded: base64) else {
        throw Self.coded(PinnedFailure.invalidArgument("expected base64 data"))
      }
      try self.socket(id).sendBinary(data)
    }

    Function("closeSocket") { (id: String, code: Int, reason: String) in
      self.lock.lock(); let socket = self.sockets[id]; self.lock.unlock()
      socket?.close(code: code, reason: reason)
    }

    Function("resetConnections") {
      self.client.resetConnections()
    }

    OnDestroy {
      self.lock.lock()
      let open = Array(self.sockets.values)
      self.sockets.removeAll()
      self.lock.unlock()
      open.forEach { $0.cancel() }
    }
  }

  private func socket(_ id: String) throws -> PinnedSocket {
    lock.lock(); defer { lock.unlock() }
    guard let socket = sockets[id] else {
      throw Exception(name: "SocketClosed", description: "socket \(id) is not open", code: "ERR_SOCKET_CLOSED")
    }
    return socket
  }

  private static func coded(_ error: Error) -> Exception {
    switch error {
    case PinnedFailure.pinMismatch:
      return Exception(
        name: "PinMismatch", description: "the Host's certificate is not the one that was paired", code: "ERR_PIN_MISMATCH")
    case PinnedFailure.invalidArgument(let message):
      return Exception(name: "InvalidArgument", description: message, code: "ERR_INVALID_ARGUMENT")
    case PinnedFailure.transport(let message):
      return Exception(name: "Transport", description: message, code: "ERR_TRANSPORT")
    default:
      return Exception(name: "Transport", description: error.localizedDescription, code: "ERR_TRANSPORT")
    }
  }
}
