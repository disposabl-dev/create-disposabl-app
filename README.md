# Create a Disposabl app

This starter kit is being rebuilt around the [Disposabl app](https://github.com/disposabl-dev/disposabl).

The starter will contain the app code. A small CLI in `packages/create-disposabl-app` will handle installation and provisioning through `npm create disposabl-app@latest`.

Apps will use `disposabl.json` to configure automatic updates, authentication, and payments.

## Platforms

Edit [disposabl.json](disposabl.json) to set the app name, ID, URL scheme, and platforms.
Web is always included. To add Android, iOS, and macOS, set `"platforms": ["web", "android", "ios", "macos"]`.
Replace [app-icon.png](apps/app/public/app-icon.png) to change the default Disposabl icon.

- `bun run dev` restarts One when you save the manifest. The config is read directly on startup.
- `bun run build` exports the website to `apps/app/dist/static` for every platform selection.

The [GitHub Actions workflow](.github/workflows/web.yml) runs checks, tests, and a web build on pull requests, pushes to `main`, and manual runs. It then builds each selected native platform and uploads the results as workflow artifacts.

- iOS names the device build after the app in `disposabl.json`, for example `My One app.ipa`. Re-sign it with your Apple certificate and provisioning profile before installing.
- Android produces a debug-signed `app.apk`.
- macOS produces `macos.zip` containing the app bundle.
