# Changelog

<!-- Human-readable updates shown on /changelog. Add new dates at the top using .agents/skills/disposabl-changelog/SKILL.md. -->

## 2026-12-21

### Real app names, package IDs, and custom icons when creating a new app

Platforms: iOS, Android, Mac, Web

New apps now start with their own display name, unique package ID, and optional custom logo right out of the box instead of generic starter branding.

- Pass a display name with spaces, package ID, and icon when scaffolding a new app.
- File downloads preserve their original filenames including spaces across web, mobile, and Mac.

### Cleaner built-in app design and expanded native controls

Platforms: iOS, Android, Mac, Web

New apps now start with cleaner typography, spacing, and native controls across every platform out of the box.

- Added native dropdown menus, filter chips, pickers, grouped lists, search fields, tabs, banners, and confirmation dialogs across iPhone, Android, Mac, and web.
- Improved default light and dark surfaces so screens feel calmer and more consistent from the first build.

## 2026-12-20

### Native iOS Liquid Glass, Android Material 3, and macOS controls

Platforms: iOS, Android, Mac, Web

Apps built with Disposabl now render native system controls automatically across every platform.

- Buttons, segmented controls, glass cards, and sheet close controls now use SwiftUI Liquid Glass on iOS, Material 3 Jetpack Compose on Android, and AppKit controls on macOS.
- Apps with custom native tab bars and navigation headers can now integrate cleanly with built-in sign-in and settings.
- iOS builds now package cleanly for direct installation with Expo Orbit.
