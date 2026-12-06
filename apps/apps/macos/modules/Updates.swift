import Foundation
#if canImport(Sparkle)
import Sparkle

// One per process: each window's session makes its own module.
private let sparkleUpdater: SPUStandardUpdaterController? = {
    guard let feed = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") as? String, !feed.isEmpty,
          let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String, !key.isEmpty else {
        return nil
    }
    return SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
}()
#endif

final class Updates: ExactModule {
    override func call(_ request: [String: Any]) -> [String: Any] {
        #if canImport(Sparkle)
        guard let controller = sparkleUpdater else {
            return ["available": false, "autoCheck": false, "autoDownload": false]
        }
        let updater = controller.updater
        if let enabled = request["setAutoDownload"] as? Bool {
            DispatchQueue.main.async {
                updater.automaticallyChecksForUpdates = true
                updater.automaticallyDownloadsUpdates = enabled
            }
        }
        if request["check"] as? Bool == true {
            // Sparkle's window opens after this call returns, not inside it.
            DispatchQueue.main.async {
                controller.checkForUpdates(nil)
            }
        }
        return [
            "available": true,
            "autoCheck": updater.automaticallyChecksForUpdates,
            "autoDownload": updater.automaticallyDownloadsUpdates,
        ]
        #else
        return ["available": false, "autoCheck": false, "autoDownload": false]
        #endif
    }
}

let exactModule: ExactModule.Type = Updates.self
