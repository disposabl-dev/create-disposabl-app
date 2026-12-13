# Create a Disposabl app

This starter kit is being rebuilt around the [Disposabl app](https://github.com/disposabl-dev/disposabl).

The starter will contain the app code. A small CLI in `packages/create-disposabl-app` will handle installation and provisioning through `npm create disposabl-app@latest`.

Apps will use `disposabl.json` to configure automatic updates, authentication, and payments.

## Platforms

Edit [disposabl.json](disposabl.json) to set the app name, ID, URL scheme, and platforms.
Web is always included. To add Android, iOS, and macOS, set `"platforms": ["web", "android", "ios", "macos"]`.
Replace [app-icon.png](apps/app/public/app-icon.png) to change the default Disposabl icon.

- `bun run dev` restarts One when you save the manifest. The config is read directly on startup.
- `bun run build` exports the site to `apps/app/dist/static` and builds selected native apps in `apps/app/.one/native`.
  Apple builds require Xcode and use the iOS Simulator for iOS. Android requires the Android SDK, NDK, and JDK.

GitHub Actions runs checks, tests, and a web build on pull requests and pushes to `main`. You can also run the [web workflow](.github/workflows/web.yml) manually.
