import ExpoModulesCore

public final class SolcoUltraStreamModule: Module {
    private let client = UltraClient()

    public func definition() -> ModuleDefinition {
        Name("SolcoUltraStream")

        Events("onControl", "onState", "onPeerDiscovered")

        OnCreate {
            client.onControlText = { [weak self] text in
                self?.sendEvent("onControl", ["text": text])
            }
            client.onState = { [weak self] state in
                self?.sendEvent("onState", ["state": state])
            }
            client.onPeerDiscovered = { [weak self] name, type in
                self?.sendEvent("onPeerDiscovered", ["name": name, "type": type])
            }
        }

        OnDestroy {
            client.disconnect()
            client.stopBonjourDiscovery()
        }

        Function("connect") { (host: String, port: Int, tokenHex: String, certSha256: String, preferHEVC: Bool) in
            guard port > 0 && port <= 65535 else { return }
            self.client.connect(host: host, port: UInt16(port), tokenHex: tokenHex, certSha256: certSha256, preferHEVC: preferHEVC)
        }

        Function("disconnect") {
            self.client.disconnect()
        }

        Function("sendControl") { (text: String) -> Bool in
            self.client.sendControl(text)
        }

        Function("sendPointerBinary") { (bytes: [UInt8]) -> Bool in
            self.client.sendPointerBinary(Data(bytes))
        }

        Function("sendPointerMove") { (x: Double, y: Double, seq: Int) -> Bool in
            self.client.sendPointerMove(x: x, y: y, seq: seq)
        }

        Function("sendPointerScroll") { (dx: Double, dy: Double, phase: Int, momentum: Int, seq: Int) -> Bool in
            self.client.sendPointerScroll(dx: dx, dy: dy, phase: phase, momentum: momentum, seq: seq)
        }

        Function("requestKeyframe") {
            self.client.requestKeyframe()
        }

        Function("startBonjourDiscovery") { (serviceType: String?) in
            self.client.startBonjourDiscovery(serviceType: serviceType ?? "_solco._tcp")
        }

        Function("stopBonjourDiscovery") {
            self.client.stopBonjourDiscovery()
        }

        View(UltraVideoView.self) {
            Prop("active") { (view: UltraVideoView, active: Bool) in
                if !active { view.flush() }
            }
        }
    }
}
