import UIKit
import WebKit
import Capacitor

/// Demo Travel CRM shell for iPhone. Adds the shared app layer (public/flydesk-app.js: haptics,
/// status-bar colour, touch polish) to every CRM page, and keeps sign-in cookies on the device.
class FlyDeskViewController: CAPBridgeViewController {

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        // Persistent store: cookies survive app restarts, so the phone stays signed in.
        config.websiteDataStore = WKWebsiteDataStore.default()
        if let url = Bundle.main.url(forResource: "flydesk-app", withExtension: "js", subdirectory: "public"),
           let source = try? String(contentsOf: url, encoding: .utf8) {
            let script = WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            config.userContentController.addUserScript(script)
        }
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        return config
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        webView?.scrollView.bounces = false
        webView?.allowsBackForwardNavigationGestures = true // swipe from the edge to go back
    }
}
