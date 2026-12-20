# Changelog

<!-- Human-readable updates shown on /changelog. Add new dates at the top using .agents/skills/disposabl-changelog/SKILL.md. -->

## 2026-12-20

### Native iOS Liquid Glass, Android Material 3, and macOS controls

Platforms: iOS, Android, Mac, Web

Apps built with Disposabl now render native system controls automatically across every platform.

- Buttons, segmented controls, glass cards, and sheet close controls now use SwiftUI Liquid Glass on iOS, Material 3 Jetpack Compose on Android, and AppKit controls on macOS.
- Apps with custom native tab bars and navigation headers can now integrate cleanly with built-in sign-in and settings.
- iOS builds now package cleanly for direct installation with Expo Orbit.
