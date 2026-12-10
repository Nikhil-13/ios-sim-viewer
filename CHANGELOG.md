# Changelog

## Unreleased

- Quieter look: the Home / Lock / Stop toolbar stays dim until you point at it or tab to it, the screen drops its heavy shadow, and messages show above the toolbar with a warning icon.
- Open simulators in editor tabs, one per tab, to watch several at once: **Simulator: Open Simulator in New Tab**, or the new button in the view's title bar. Each tab has its own stream and input, and its own Choose Simulator and Reconnect buttons. Command Palette commands act on the tab in front, else the side bar view.
- A simulator opened in a tab leaves the side bar view, and comes back to it when the tab closes.
- Tabs come back after a window reload, each on its own simulator. A tab never switches to another simulator on its own: if its simulator shuts down, it says so.

## 0.1.2

- Works with Xcode 26 on macOS 26, not just Xcode 27 (checked with Xcode 26.6, iOS 26.5).
- Fix "Couldn't list simulators: unable to find utility simctl" when `xcode-select` points at the Command Line Tools: the extension now uses `/Applications/Xcode.app`.

## 0.1.1

- Fix touches landing too high on display-zoom devices (iPhone 12/13 mini, 6–8 Plus). These render at a larger UIKit point size than the companion reports, so touches drifted toward the bottom; the viewer now maps to the real UIKit size and they land where you click.
- Swipe up from the bottom edge to go Home, and swipe up then hold to open the App Switcher. The home-indicator gesture can't be injected directly, so these map to the Home button (double-press for the switcher).

## 0.1.0

First release: the booted iOS simulator in a VS Code view, with hardware-decoded H.264 video, live touch, trackpad scrolling, a hardware keyboard, clipboard sync, Home and Lock, and a simulator picker that boots shut-down devices.
