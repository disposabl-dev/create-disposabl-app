import Foundation
import UserNotifications

@objc(NotificationService)
final class NotificationService: UNNotificationServiceExtension {
    private let lock = NSLock()
    private var callback: ((UNNotificationContent) -> Void)?
    private var fallback: UNNotificationContent?
    private var updated: UNMutableNotificationContent?
    private var download: URLSessionDownloadTask?
    private var receiptTask: URLSessionDataTask?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        let userInfo = request.content.userInfo
        let imageUrl: URL? = {
            guard let raw = userInfo["image"] as? String,
                  let url = URL(string: raw), url.scheme == "https" else { return nil }
            return url
        }()
        let receipt: (URL, Data)? = {
            guard let rawUrl = userInfo["receiptUrl"] as? String,
                  let deliveryId = userInfo["deliveryId"] as? String, !deliveryId.isEmpty,
                  let receiptToken = userInfo["receiptToken"] as? String, !receiptToken.isEmpty,
                  let comps = URLComponents(string: rawUrl),
                  comps.scheme == "https",
                  comps.path == "/notifications/receipt",
                  comps.user == nil, comps.password == nil,
                  comps.query == nil, comps.fragment == nil,
                  let url = comps.url,
                  let body = try? JSONSerialization.data(withJSONObject: [
                      "deliveryId": deliveryId,
                      "receiptToken": receiptToken,
                      "source": "ios_extension",
                  ]) else { return nil }
            return (url, body)
        }()

        guard (imageUrl != nil || receipt != nil),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            handler(request.content)
            return
        }

        lock.lock()
        callback = handler
        fallback = request.content
        updated = content
        lock.unlock()

        let group = DispatchGroup()

        if let (url, body) = receipt {
            group.enter()
            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForRequest = 2.5
            config.timeoutIntervalForResource = 2.5
            let session = URLSession(configuration: config)
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
            let task = session.dataTask(with: req) { _, _, _ in
                session.finishTasksAndInvalidate()
                group.leave()
            }
            lock.lock()
            receiptTask = task
            lock.unlock()
            task.resume()
        }

        if let url = imageUrl {
            group.enter()
            let config = URLSessionConfiguration.ephemeral
            config.timeoutIntervalForResource = 15
            let session = URLSession(configuration: config)
            let task = session.downloadTask(with: url) { [weak self] file, response, _ in
                defer {
                    session.finishTasksAndInvalidate()
                    group.leave()
                }
                let types = ["image/jpeg": "jpg", "image/png": "png", "image/gif": "gif"]
                guard let file, let response = response as? HTTPURLResponse, response.statusCode == 200,
                      response.url?.scheme == "https", let ext = types[response.mimeType ?? ""],
                      let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 10_000_000
                else { return }
                do {
                    let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
                    try FileManager.default.moveItem(at: file, to: target)
                    let attachment = try UNNotificationAttachment(identifier: "image", url: target)
                    self?.attach(attachment)
                } catch {}
            }
            lock.lock()
            download = task
            lock.unlock()
            task.resume()
        }

        group.notify(queue: .global(qos: .userInitiated)) { [weak self] in
            self?.finish()
        }
    }

    private func attach(_ attachment: UNNotificationAttachment) {
        lock.lock()
        if callback != nil {
            updated?.attachments = [attachment]
        }
        lock.unlock()
    }

    private func finish() {
        lock.lock()
        let handler = callback
        callback = nil
        let value: UNNotificationContent? = (updated?.copy() as? UNNotificationContent) ?? fallback
        updated = nil
        fallback = nil
        download = nil
        receiptTask = nil
        lock.unlock()
        if let value { handler?(value) }
    }

    override func serviceExtensionTimeWillExpire() {
        lock.lock()
        let dl = download
        let rc = receiptTask
        download = nil
        receiptTask = nil
        lock.unlock()
        dl?.cancel()
        rc?.cancel()
        finish()
    }
}
