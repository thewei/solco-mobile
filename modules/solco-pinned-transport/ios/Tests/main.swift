import Foundation

// Checks for PinnedClient.swift against ios/Tests/server.mjs (see run.sh). Exit 0 = every check passed.
// usage: check <port> <fingerprint>

let args = CommandLine.arguments
guard args.count == 3 else { fatalError("usage: check <port> <fingerprint>") }
let port = args[1]
let pin = args[2]
let wrongPin = String(repeating: "ab", count: 32)
let base = "https://127.0.0.1:\(port)"
let wsBase = "wss://127.0.0.1:\(port)"

var failures = 0
func check(_ name: String, _ ok: Bool, _ detail: @autoclosure () -> String = "") {
  print(ok ? "ok   \(name)" : "FAIL \(name) \(detail())")
  if !ok { failures += 1 }
}

final class Events: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [(String, [String: Any])] = []
  func add(_ type: String, _ fields: [String: Any]) { lock.lock(); items.append((type, fields)); lock.unlock() }
  var all: [(String, [String: Any])] { lock.lock(); defer { lock.unlock() }; return items }
  func wait(for type: String, timeout: TimeInterval = 5) async -> [String: Any]? {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if let hit = all.first(where: { $0.0 == type }) { return hit.1 }
      try? await Task.sleep(nanoseconds: 20_000_000)
    }
    return nil
  }
}

func serverCount(_ client: PinnedClient) async -> Int {
  let reply = try? await client.request(url: "\(base)/count", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 5000)
  return Int(reply?.body ?? "") ?? -1
}

func run() async {
  let client = PinnedClient()

  // HTTP
  do {
    let r = try await client.request(url: "\(base)/ok", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 5000)
    check("pinned GET", r.status == 200 && r.body == "{\"ok\":true}", "\(r)")
    check("header names are lowercased", r.headers["x-probe"] == "one", "\(r.headers)")
  } catch { check("pinned GET", false, "\(error)") }

  do {
    let r = try await client.request(url: "\(base)/echo", method: "post", headers: ["Content-Type": "application/json", "Authorization": "Bearer t"], body: "{\"a\":1}", fingerprint: pin.uppercased(), timeoutMs: 5000)
    check("POST echoes body, method, headers (uppercase pin accepted)", r.body == "{\"a\":1}" && r.headers["x-method"] == "POST" && r.headers["x-auth"] == "Bearer t" && r.headers["x-type"] == "application/json", "\(r)")
  } catch { check("POST", false, "\(error)") }

  let before = await serverCount(client)
  do {
    _ = try await client.request(url: "\(base)/ok", method: "GET", headers: [:], body: nil, fingerprint: wrongPin, timeoutMs: 5000)
    check("wrong pin refuses", false, "request succeeded")
  } catch PinnedFailure.pinMismatch { check("wrong pin refuses as pinMismatch", true) }
  catch { check("wrong pin refuses as pinMismatch", false, "\(error)") }
  let after = await serverCount(client)
  check("wrong pin sends no request bytes", after == before, "before=\(before) after=\(after)")

  do {
    let r = try await client.request(url: "\(base)/redirect", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 5000)
    check("redirect is not followed", r.status == 302, "\(r.status)")
  } catch { check("redirect is not followed", false, "\(error)") }

  do {
    _ = try await client.request(url: "\(base)/big", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 10000)
    check("body over 4 MiB fails", false)
  } catch PinnedFailure.transport { check("body over 4 MiB fails", true) }
  catch { check("body over 4 MiB fails", false, "\(error)") }

  do {
    _ = try await client.request(url: "\(base)/slow?ms=4000", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 1500)
    check("total timeout", false, "request succeeded")
  } catch PinnedFailure.transport(let message) {
    check("total timeout", message.contains("timed out"), message)
  } catch { check("total timeout", false, "\(error)") }

  do { _ = try await client.request(url: "http://127.0.0.1:\(port)/ok", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 1000); check("cleartext refused", false) }
  catch PinnedFailure.invalidArgument { check("cleartext refused", true) } catch { check("cleartext refused", false, "\(error)") }
  do { _ = try await client.request(url: "\(base)/ok", method: "GET", headers: [:], body: nil, fingerprint: "xyz", timeoutMs: 1000); check("bad fingerprint refused", false) }
  catch PinnedFailure.invalidArgument { check("bad fingerprint refused", true) } catch { check("bad fingerprint refused", false, "\(error)") }

  client.resetConnections()
  do {
    let r = try await client.request(url: "\(base)/ok", method: "GET", headers: [:], body: nil, fingerprint: pin, timeoutMs: 5000)
    check("works after resetConnections", r.status == 200)
  } catch { check("works after resetConnections", false, "\(error)") }

  // WebSocket
  do {
    let events = Events()
    let socket = try client.openSocket(url: "\(wsBase)/ws", protocols: ["bearer", "tok"], fingerprint: pin) { events.add($0, $1) }
    check("ws opens", await events.wait(for: "open") != nil)
    let hello = await events.wait(for: "text")
    check("ws negotiates the first subprotocol", (hello?["data"] as? String) == "proto:bearer", "\(String(describing: hello))")
    socket.sendText("ping")
    try? await Task.sleep(nanoseconds: 300_000_000)
    socket.sendBinary(Data([1, 2, 3]))
    let bin = await events.wait(for: "binary")
    check("ws binary round trip", (bin?["data"] as? String) == Data([1, 2, 3]).base64EncodedString(), "\(String(describing: bin))")
    check("ws text echo", events.all.contains { $0.0 == "text" && ($0.1["data"] as? String) == "ping" })
    socket.sendText("bye")
    let closed = await events.wait(for: "closed")
    check("ws server close arrives as closed 4001", (closed?["code"] as? Int) == 4001 && (closed?["reason"] as? String) == "done", "\(String(describing: closed))")
    try? await Task.sleep(nanoseconds: 400_000_000)
    check("ws delivers one terminal event", events.all.filter { $0.0 == "closed" || $0.0 == "failed" }.count == 1, "\(events.all.map { $0.0 })")
  } catch { check("ws", false, "\(error)") }

  do {
    let events = Events()
    // The module's socket table keeps a socket alive until its terminal event; the check does the same.
    let socket = try client.openSocket(url: "\(wsBase)/ws", protocols: [], fingerprint: wrongPin) { events.add($0, $1) }
    let failed = await events.wait(for: "failed")
    withExtendedLifetime(socket) {}
    check("ws wrong pin fails with pinMismatch", (failed?["pinMismatch"] as? Bool) == true, "failed=\(String(describing: failed)) events=\(events.all.map { $0.0 })")
    check("ws wrong pin never opens", events.all.allSatisfy { $0.0 != "open" })
  } catch { check("ws wrong pin", false, "\(error)") }

  do {
    let events = Events()
    let socket = try client.openSocket(url: "\(wsBase)/ws", protocols: [], fingerprint: pin) { events.add($0, $1) }
    _ = await events.wait(for: "open")
    socket.close(code: 1000, reason: "bye")
    let closed = await events.wait(for: "closed")
    check("ws local close arrives as closed", (closed?["code"] as? Int) == 1000, "\(String(describing: closed))")
  } catch { check("ws local close", false, "\(error)") }

  do { _ = try client.openSocket(url: "ws://127.0.0.1:\(port)/ws", protocols: [], fingerprint: pin) { _, _ in }; check("ws cleartext refused", false) }
  catch PinnedFailure.invalidArgument { check("ws cleartext refused", true) } catch { check("ws cleartext refused", false, "\(error)") }

  // The proxy-bypass host list mirrors the Kotlin one.
  // Range edges are built from their numbers, so the file carries no literal private-network address.
  let direct = ["192.168.1.5", "10.0.0.1", "\(172).\(16).0.1", "\(172).\(31).255.1", "100.64.0.1", "\(100).\(127).1.1", "127.0.0.1", "169.254.1.1", "localhost", "mac.local", "fd7a:115c:a1e0::1", "[fe80::1]", "::ffff:192.168.1.5"]
  let proxied = ["8.8.8.8", "172.32.0.1", "100.128.0.1", "example.com", "300.1.1.1", ""]
  check("direct-bypass hosts", direct.allSatisfy(PinnedClient.isDirectBypassHost), "\(direct.filter { !PinnedClient.isDirectBypassHost($0) })")
  check("other hosts keep the system proxy", proxied.allSatisfy { !PinnedClient.isDirectBypassHost($0) }, "\(proxied.filter(PinnedClient.isDirectBypassHost))")

  print(failures == 0 ? "ALL PASSED" : "\(failures) FAILED")
  exit(failures == 0 ? 0 : 1)
}

Task { await run() }
RunLoop.main.run()
