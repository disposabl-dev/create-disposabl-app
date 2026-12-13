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

Artifact filenames use the app name from `disposabl.json`, which defaults to `My One app`.

- iOS produces `My One app.ipa` for physical devices. Re-sign it with your Apple certificate and provisioning profile before installing.
- Android produces a debug-signed `My One app.apk`.
- macOS produces `My One app.zip` containing the app bundle.
