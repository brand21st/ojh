# PostBus Print Agent — releases and auto updates

The desktop app (Windows and macOS) checks
`https://www.postbus.in/api/v1/public/print-agent/updater/{target}/{arch}/{version}` on launch
and every 6 hours. postbus.in answers from the newest **published, non-pre-release** GitHub
release tagged `print-agent-v*` in `brand21st/ojh`. If GitHub has none, or the env manifest
(`PRINT_AGENT_UPDATE_*`) is newer, it uses the env manifest.

## One-time: GitHub secrets

Add these in GitHub → repo Settings → Secrets and variables → Actions. Never commit them.

| Secret | What it is |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Contents of `print-agent-desktop/.tauri/signing.key` (empty password). Must stay the same key, or installed agents stop updating. |
| `APPLE_CERTIFICATE` | Developer ID Application certificate exported as `.p12`, base64-encoded (`base64 -i cert.p12`). |
| `APPLE_CERTIFICATE_PASSWORD` | The password you set when exporting the `.p12`. |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Your Company (TEAMID)`. |
| `APPLE_ID` | Apple ID email used for notarization. |
| `APPLE_PASSWORD` | App-specific password for that Apple ID (appleid.apple.com → Sign-In and Security). |
| `APPLE_TEAM_ID` | 10-character Team ID from developer.apple.com → Membership. |
| `KEYCHAIN_PASSWORD` | Any random string; used for the temporary build keychain. |

## Release a new version

1. Bump `version` in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
2. Merge, then tag and push: `git tag print-agent-v0.3.0 && git push origin print-agent-v0.3.0`.
3. GitHub Actions (`.github/workflows/print-agent.yml`) tests on Windows and macOS, including a
   real print to a virtual printer on each, then builds, signs and notarizes, and publishes a
   **pre-release** with the Windows installer, the universal Mac `.dmg`, updater bundles with
   `.sig` files and `latest.json`.
4. Install the pre-release on a real PC and a real Mac, pair, and print one label each.
5. Check the release's `latest.json` lists `windows-x86_64`, `darwin-aarch64` and
   `darwin-x86_64`; without the Windows entry, Windows agents stay on the env-manifest version.
6. On GitHub, edit the release and untick **Set as a pre-release**. Within about 20 minutes the
   download buttons on postbus.in and auto-update for installed agents switch to this version.

Every push that touches `print-agent-desktop/` runs the same tests without releasing.

## Fallback: env manifest

`PRINT_AGENT_UPDATE_VERSION`, `PRINT_AGENT_UPDATE_URL`, `PRINT_AGENT_UPDATE_SIGNATURE` and
optional `PRINT_AGENT_UPDATE_NOTES` on production still work for Windows (0.2.4 is served this
way). The higher of the env version and the GitHub release wins.
