import OSLog

/// One place for the app's unified-log categories, so Console
/// and `log stream` can filter by subsystem instead of drowning
/// in print output. Debug-level by default; failures that the UI
/// also reports are still worth an error line here.
public enum Log {
    public static let api = Logger(subsystem: "com.commonplacejv.app", category: "api")
    public static let keyboard = Logger(subsystem: "com.commonplacejv.app", category: "keyboard")
    public static let widgets = Logger(subsystem: "com.commonplacejv.app", category: "widgets")
    public static let spotlight = Logger(subsystem: "com.commonplacejv.app", category: "spotlight")
    public static let network = Logger(subsystem: "com.commonplacejv.app", category: "network")
}
