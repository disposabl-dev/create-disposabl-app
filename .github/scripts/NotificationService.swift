import Foundation
import UserNotifications

@objc(NotificationService)
final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var callback: ((UNNotificationContent) -> Void)?
    private var fallback: UNNotificationContent?
    private var download: URLSessionDownloadTask?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        guard let raw = request.content.userInfo["image"] as? String,
              let url = URL(string: raw), url.scheme == "https",
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            handler(request.content)
            return
        }
        lock.lock()
        callback = handler
        fallback = request.content
        lock.unlock()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 15
        let session = URLSession(configuration: configuration)
        download = session.downloadTask(with: url) { [weak self] file, response, _ in
            defer { session.finishTasksAndInvalidate() }
            let types = ["image/jpeg": "jpg", "image/png": "png", "image/gif": "gif"]
            guard let file, let response = response as? HTTPURLResponse, response.statusCode == 200,
                  response.url?.scheme == "https", let ext = types[response.mimeType ?? ""],
                  let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 10_000_000
            else { self?.finish(nil); return }
            do {
                let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
                try FileManager.default.moveItem(at: file, to: target)
                content.attachments = [try UNNotificationAttachment(identifier: "image", url: target)]
                self?.finish(content)
            } catch { self?.finish(nil) }
        }
        download?.resume()
    }

    private func finish(_ content: UNNotificationContent?) {
        lock.lock()
        let handler = callback
        callback = nil
        let value = content ?? fallback
        lock.unlock()
        if let value { handler?(value) }
    }

    override func serviceExtensionTimeWillExpire() {
        download?.cancel()
        finish(nil)
    }
}
