import Foundation
#if canImport(Sparkle)
import Sparkle

private final class SparkleStatusDelegate: NSObject, SPUUpdaterDelegate {
    private let lock = NSLock()
    private var _status = "idle", _availableVersion = ""
    private func withLock<T>(_ body: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return body() }
    var status: String { withLock { _status } }
    var availableVersion: String { withLock { _availableVersion } }
    func setStatus(_ next: String, version: String? = nil) { withLock { _status = next; if let v = version { _availableVersion = v } } }
    func updater(_ updater: SPUUpdater, didFindValidUpdate item: SUAppcastItem) { setStatus("downloading", version: item.displayVersionString) }
    func updaterDidNotFindUpdate(_ updater: SPUUpdater, error: any Error) { setStatus("idle", version: "") }
    func updater(_ updater: SPUUpdater, didDownloadUpdate item: SUAppcastItem) { setStatus("readyToInstall", version: item.displayVersionString) }
    func updater(_ updater: SPUUpdater, didAbortWithError error: any Error) { setStatus("idle") }
    func updater(_ updater: SPUUpdater, willInstallUpdateOnQuit item: SUAppcastItem, immediateInstallationBlock immediateInstallHandler: @escaping () -> Void) {
        setStatus("readyToInstall", version: item.displayVersionString)
    }
}

private let sparkleDelegate = SparkleStatusDelegate()
// One per process: each window's session makes its own module.
private let sparkleUpdater: SPUStandardUpdaterController? = {
    guard let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String, !feed.isEmpty,
          let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String, !key.isEmpty else { return nil }
    let controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: sparkleDelegate, userDriverDelegate: nil)
    controller.updater.automaticallyChecksForUpdates = true
    controller.updater.automaticallyDownloadsUpdates = true
    return controller
}()
#endif

private let idleReply: [String: Any] = ["available": false, "status": "idle", "availableVersion": ""]

final class Updates: ExactModule {
    override func call(_ request: [String: Any]) -> [String: Any] {
        #if canImport(Sparkle)
        guard let controller = sparkleUpdater else { return idleReply }
        if request["check"] as? Bool == true {
            if sparkleDelegate.status == "idle" { sparkleDelegate.setStatus("checking") }
            DispatchQueue.main.async { controller.checkForUpdates(nil) }
        }
        return ["available": true, "status": sparkleDelegate.status, "availableVersion": sparkleDelegate.availableVersion]
        #else
        return idleReply
        #endif
    }
}

let exactModule: ExactModule.Type = Updates.self
