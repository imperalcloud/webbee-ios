import SwiftUI
import WidgetKit

@main
struct WebbeeIslandBundle: WidgetBundle {
    var body: some Widget {
        WebbeeHomeWidget()
        if #available(iOS 16.2, *) {
            WebbeeLiveActivityWidget()
        }
    }
}

