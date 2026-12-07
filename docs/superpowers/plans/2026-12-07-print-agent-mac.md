# PostBus Print Agent for Mac — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Tauri Print Agent that builds, signs, tests and publishes for Windows and macOS through GitHub Actions. postbus.in serves the newest promoted release for downloads and auto-updates.

**Architecture:** Platform code sits behind `#[cfg(target_os)]` in the existing Rust modules. macOS prints through CUPS (`lpstat`/`lp`), choosing the driver's own `PageSize`, which is the same idea as the Windows `choose_paper` fix. A GitHub Actions workflow tests both OSes on every push that touches the agent. A `print-agent-v*` tag builds a signed and notarized **pre-release**. postbus.in reads only non-prerelease releases, so a release reaches merchants only after the user unticks "pre-release" on GitHub.

**Tech Stack:** Tauri 2, Rust, `keyring` (macOS Keychain), `tauri-plugin-autostart`, GitHub Actions + `tauri-apps/tauri-action@v0`, Next.js route handlers, vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-print-agent-mac-design.md`. The user chose the defaults on 2026-12-07; see the Decisions section of the spec.

## Global Constraints

- Work on branch `feat/print-agent-mac` in worktree `D:\pb-print-agent-mac`, cut from prod `ffa1284`. Never touch the main checkout's index.
- Agent version is **0.3.0** in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
- Keep the updater public key in `tauri.conf.json` unchanged. The signing key `.tauri/signing.key` has an empty password.
- macOS minimum is `11.0`. Ship one universal app (`universal-apple-darwin`) as a `.dmg`. Windows stays an NSIS x64 installer.
- Repo `brand21st/ojh` is public. Releases use tags `print-agent-v<semver>` and are published as **prerelease: true**.
- postbus.in never offers or links a prerelease or draft. The existing `PRINT_AGENT_UPDATE_*` env vars and `public/downloads` 0.2.4 file stay as the fallback; when both exist, the higher version wins.
- Signing secrets live only in GitHub repo secrets: `TAURI_SIGNING_PRIVATE_KEY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, `KEYCHAIN_PASSWORD`. Nothing secret is committed.
- Windows printing behaviour must not change. All existing tests plus `real_print` must still pass on Windows.
- Merchant-facing copy says "computer" or "printer", never "Windows", on code paths shared with Mac.
- Production deploys follow the release-branch + Coolify `git_commit_sha` pin flow, and only after the user's go-ahead for that deploy.

## Review Focus

1. **A Mac printer whose driver has no 4×6 size.** Expect the closest size within 8% (A6), never Letter, and the job still succeeds. Tested in Task 2, `mac_media_falls_back_to_closest_page_size`.
2. **A Mac printer that is paused or disabled in CUPS.** Expect a clear "printer is paused or offline" error, retried like Windows offline errors, not a job silently stuck in the queue. Tested in Task 2, `disabled_printer_is_offline_and_retryable`.
3. **Printer names with spaces or non-ASCII characters** (CUPS queue `HP_LaserJet` vs display name "HP LaserJet"). Expect the CUPS queue name to be what `lp -d` receives and what selection stores. Tested in Task 2, `queue_name_is_used_for_lp_and_local_id`.
4. **Hitting GitHub's API rate limit, or GitHub being down, while the web app looks up releases.** Expect the env/constant fallback to keep serving 0.2.4 and the updater to keep answering, not errors or 500s. Tested in Task 4, `falls_back_to_env_manifest_when_github_fails`.
5. **A merchant on 0.2.4 Windows when 0.3.0 is promoted.** Expect the Windows updater manifest to come from the release's `latest.json` `windows-x86_64` entry, with a signature that verifies against the existing public key. Tested in Task 4, `windows_update_comes_from_release_latest_json`, and checked by hand in Task 6.

---

### Task 1: Split platform code and make the crate build on macOS

**Files:**
- Modify: `print-agent-desktop/src-tauri/Cargo.toml`, `src/print_pdf.rs`, `src/printers.rs`, `src/credentials.rs`, `src/pairing.rs`, `src/toast.rs`, `src/lib.rs`, `src/App.tsx`
- Create: `print-agent-desktop/src-tauri/src/print_windows.rs`, plus a stub `print_macos.rs` that Task 2 fills in.

**Interfaces:**
- Produces (shared, in `print_pdf.rs`): `paper_inches`, `apply_orientation`, `portrait_tenths_mm`, `choose_paper`, `PaperChoice`, `fit_dest_rect`, `is_print_error_retryable`, `PrintResult`.
- Produces (per-OS, same signatures in both platform modules, re-exported from `print_pdf`): `print_test_pdf(dir: &Path, printer_name: &str, preferred_local_id: Option<&str>) -> Result<PrintResult, String>` and `print_label_pdf(pdf: &Path, printer_name: &str, paper_size: &str, copies: u32, orientation: Option<&str>, preferred_local_id: Option<&str>) -> Result<i32, String>`.
- Produces: `pairing::platform_name() -> &'static str` (`"windows"` | `"macos"`) and `pairing::os_label() -> String` (macOS: `"macOS <sw_vers -productVersion>"`).

- [ ] **Step 1:** Move `windows` and `windows-sys` to `[target.'cfg(windows)'.dependencies]`. Add `[target.'cfg(target_os = "macos")'.dependencies] keyring = { version = "3", features = ["apple-native"] }`. Add `tauri-plugin-autostart = "2"` for all desktop targets.
- [ ] **Step 2:** Move the Windows rendering/GDI functions (`render_pdf_page`, `pdf_page_count`, `submit_bitmap_to_driver*`, `driver_paper_forms`, `print_label_pdf_to_file`, and the `real_print` test) into `print_windows.rs` under `#[cfg(windows)]`. Keep the shared pure functions and their tests in `print_pdf.rs`.
- [ ] **Step 3:** Implement macOS `save/load/delete_credential` with `keyring::Entry::new("in.postbus.print-agent", "device-credential")`, storing the same JSON as on Windows. Add test `macos_keychain_round_trip` behind `#[cfg(target_os = "macos")]`.
- [ ] **Step 4:** `pairing.rs`: send `platform_name()` and `os_label()`. `computer_name()` on macOS comes from `scutil --get ComputerName`, falling back to `"Mac"`. Add test `platform_name_matches_target`.
- [ ] **Step 5:** `toast.rs` fallback body becomes `"Sending a shipping label to your printer"`. Update its two tests to that string. In `App.tsx`, make the five Windows strings neutral ("print queue", "Names come from your computer", "Default printer", "selected printer driver"; the spooler message becomes "Sent the test page to {printer}…").
- [ ] **Step 6:** In `lib.rs`, register `tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None)` and enable it on first run only, using a settings flag `autostartInitialized`. Add an `autostart_enabled`/`set_autostart` command pair and a "Start when the computer starts" toggle in `App.tsx`.
- [ ] **Step 7:** Bump the version to 0.3.0. Set `bundle.targets` to `["nsis", "dmg", "app"]`. Add `bundle.macOS: { "minimumSystemVersion": "11.0", "hardenedRuntime": true }` and `bundle.icon` entries that exist; generate `icons/icon.icns` with `npx tauri icon app-icon.svg` if it is missing.
- [ ] **Step 8:** Run `cargo test` on Windows. Expected: all existing tests pass. Run `cargo test real_print -- --ignored --test-threads=1`. Expected: PASS. Run `rustup target add aarch64-apple-darwin` then `cargo check --target aarch64-apple-darwin --lib`. Expected: compiles; if a C dependency fails only at link time, record that and rely on Task 3 CI.
- [ ] **Step 9:** Commit "Split Print Agent platform code and prepare the macOS build."

### Task 2: macOS printing through CUPS

**Files:**
- Modify: `print-agent-desktop/src-tauri/src/print_macos.rs`, `src/printers.rs`
- Test: inline `#[cfg(test)]` in both files. The parser tests run on every OS, using captured `lpstat`/`lpoptions` output as fixtures.

**Interfaces:**
- Consumes: `choose_paper`, `portrait_tenths_mm`, `paper_inches`, `apply_orientation` from Task 1.
- Produces: `printers::parse_lpstat(destinations: &str, default: &str, devices: &str, status: &str) -> Vec<PrinterInfo>`, `print_macos::parse_page_sizes(lpoptions_l: &str) -> Vec<(String, i32, i32)>` (name, tenths-mm portrait), `print_macos::lp_args(queue: &str, media: &str, copies: u32, landscape: bool, file: &Path) -> Vec<String>`, `print_macos::parse_request_id(stdout: &str) -> Option<i32>`.

- [ ] **Step 1: Write failing parser tests**
  - `queue_name_is_used_for_lp_and_local_id`: `lpstat -e` output `HP_LaserJet\nTVS_LP46` gives `PrinterInfo.name == "HP_LaserJet"` and `local_id == local_id("HP_LaserJet", "<device uri>")`. The port is the `lpstat -v` URI, and `classify_port` marks `usb://…` as USB.
  - `default_printer_is_marked`: `lpstat -d` output `system default destination: TVS_LP46` gives `is_default` for TVS_LP46 only.
  - `disabled_printer_is_offline_and_retryable`: a `lpstat -p` line containing `disabled` gives the status `PrinterStatus::Offline`. The print path then errors with a message containing `"offline"`, and `is_print_error_retryable` returns true for it.
  - `page_sizes_parse_ppd_pwg_and_wxh`: `PageSize/Media Size: *Letter A4 A6 w288h432 na_index-4x6_4x6in Custom.WIDTHxHEIGHT` gives `A4=(2100,2970)`, `A6=(1050,1480)`, `w288h432=(1016,1524)`, `na_index-4x6_4x6in=(1016,1524)`, and Custom is skipped.
  - `mac_media_falls_back_to_closest_page_size`: with only `Letter A4 A6` available, a 4×6 request picks `A6`. With nothing parseable it uses `Custom.4x6in`.
  - `lp_args_are_exact`: `lp_args("TVS_LP46","w288h432",2,false,"/tmp/a.pdf") == ["-d","TVS_LP46","-n","2","-o","media=w288h432","-o","fit-to-page","/tmp/a.pdf"]`. Landscape adds `-o orientation-requested=4` before the file.
  - `request_id_parses`: `"request id is TVS_LP46-42 (1 file(s))"` gives `Some(42)`.
- [ ] **Step 2:** Run `cargo test parse_ lp_args request_id page_sizes media_`. Expected: FAIL (functions missing).
- [ ] **Step 3:** Implement the parsers. Map named sizes through a fixed table (A3/A4/A5/A6/Letter/Legal/4x6). Parse `wNNNhNNN` as points and PWG names by their trailing `_WxH(in|mm)`. Turn the forms into `(index, w, h)` for `choose_paper`, and map the chosen index back to the PageSize name.
- [ ] **Step 4:** Implement the macOS `list_installed_printers` by running `lpstat -e`, `-d`, `-v`, `-p` (an empty CUPS setup returns `Ok(vec![])`). Implement `print_label_pdf`: resolve the printer, refuse if disabled, read `lpoptions -p <queue> -l`, choose media, run `lp` once with `-n copies` for the whole PDF, parse the request id, and log a `paper_choice` diagnostics event. `print_test_pdf` writes `test_pdf::build_test_pdf()` and prints it as 4×6.
- [ ] **Step 5:** Add the macOS `real_print` test (`#[ignore]`): it prints the test PDF to queue `$POSTBUS_TEST_QUEUE` (default `PostBusTest`), waits for `lpstat -W completed -o` to list the job, and asserts the output file in `$POSTBUS_TEST_OUTPUT_DIR` exists and is non-empty.
- [ ] **Step 6:** Run `cargo test` on Windows. Expected: all parser tests pass there too, and the Windows tests are unchanged.
- [ ] **Step 7:** Commit "Print on macOS through CUPS using the driver's own page sizes."

### Task 3: GitHub Actions — test both OSes, release signed pre-releases

**Files:**
- Create: `.github/workflows/print-agent.yml`
- Modify: `print-agent-desktop/UPDATES.md` (replace the manual steps with the tag → pre-release → promote flow and the secrets list)

**Interfaces:**
- Produces: a GitHub Release `print-agent-v<version>` (prerelease) with assets `*_x64-setup.exe`, `*_x64-setup.exe.sig`, `*_universal.dmg`, `*_universal.app.tar.gz`, `*.app.tar.gz.sig`, `latest.json`. `latest.json.platforms` has keys `windows-x86_64`, `darwin-aarch64` and `darwin-x86_64`, each with `{url, signature}`.

- [ ] **Step 1:** Trigger on `push` to any branch with `paths: ['print-agent-desktop/**', '.github/workflows/print-agent.yml']`, on tags `print-agent-v*`, and on `workflow_dispatch`.
- [ ] **Step 2: `test` job** (matrix `windows-latest`, `macos-latest`, `working-directory: print-agent-desktop`): checkout → setup-node 20 with npm cache → `dtolnay/rust-toolchain@stable` (macOS adds both apple targets) → `Swatinem/rust-cache` (workspace `print-agent-desktop/src-tauri`) → `npm ci` → `npm run build` → `cargo test` in `src-tauri` → virtual printer + `cargo test real_print -- --ignored --test-threads=1 --nocapture`.
  - Windows virtual printer: make sure "Microsoft Print to PDF" exists (`Enable-WindowsOptionalFeature -Online -FeatureName Printing-PrintToPDFServices-Features -NoRestart` if `Get-Printer` lacks it).
  - macOS virtual printer: set `FileDevice Yes` in `/etc/cups/cups-files.conf`, restart cupsd, then `lpadmin -p PostBusTest -E -v file:///tmp/postbus-print/out.prn -m everywhere` (or the system Generic PPD if `everywhere` fails). Set `POSTBUS_TEST_OUTPUT_DIR=/tmp/postbus-print`.
- [ ] **Step 3: `release` job** (only on tags, `needs: test`, matrix Windows plus macOS `--target universal-apple-darwin`, `permissions: contents: write`): `tauri-apps/tauri-action@v0` with `projectPath: print-agent-desktop`, `tagName: ${{ github.ref_name }}`, `releaseName: "PostBus Print Agent __VERSION__"`, `prerelease: true`, `releaseDraft: false`, `includeUpdaterJson: true`, and env `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ""` and the Apple secrets (macOS only).
- [ ] **Step 4:** Push the branch. Expected: the `test` job is green on both OSes. Read results through the GitHub API (`/repos/brand21st/ojh/actions/runs?branch=feat/print-agent-mac`) or the Actions page. Iterate until green.
- [ ] **Step 5:** Commit "Build, test and release the Print Agent for Windows and macOS in GitHub Actions."

### Task 4: Web — newest promoted release drives downloads and updates

**Files:**
- Create: `modules/print-agent/releases.ts`, `modules/print-agent/releases.test.ts`, `app/api/v1/public/print-agent/latest/route.ts`, `app/api/v1/public/print-agent/download/[platform]/route.ts`
- Modify: `modules/print-agent/updater.ts` (+ `updater.test.ts`), `app/api/v1/public/print-agent/updater/[target]/[arch]/[currentVersion]/route.ts`, `lib/print-agent/download.ts`, `components/print-agent/print-agent-download-buttons.tsx`, `components/dashboard/print-agent-download-card.tsx`, `app/(site)/(marketing)/print-agent/page.tsx`

**Interfaces:**
- Produces: `type PrintAgentRelease = { version: string; publishedAt: string; windows: Asset | null; mac: Asset | null; updaters: Record<"windows-x86_64"|"darwin-aarch64"|"darwin-x86_64", { url: string; signature: string }>; notes?: string }` with `Asset = { url: string; fileName: string; sizeBytes: number }`. `getLatestPrintAgentRelease(fetchImpl?: typeof fetch): Promise<PrintAgentRelease | null>` (cached 10 minutes, `next: { revalidate: 600 }`). `resolvePrintAgentUpdate(target, arch, currentVersion): Promise<PrintAgentUpdateManifest | null>` (now async).
- `GET /api/v1/public/print-agent/latest` returns `{ version, windows: {url,sizeLabel}|null, mac: {url,sizeLabel}|null }`. `GET /api/v1/public/print-agent/download/{windows|mac}` returns a 302 to the asset, or a 302 to `/print-agent?unavailable=mac`.

- [ ] **Step 1: Write failing tests** in `releases.test.ts`, with mocked fetch and fixture JSON:
  - `picks_newest_non_prerelease_print_agent_tag`: releases `[v0.4.0 prerelease, other-tag, print-agent-v0.3.0, print-agent-v0.2.9]` give version `0.3.0`.
  - `ignores_drafts_and_prereleases_entirely`: only prereleases gives `null`.
  - `maps_assets_and_latest_json`: `.exe`, `.dmg` and the `latest.json` platforms are read into `windows`, `mac` and `updaters`.
  - `falls_back_to_env_manifest_when_github_fails`: fetch rejects or returns 403, and `resolvePrintAgentUpdate("windows","x86_64","0.2.3")` still returns the env 0.2.4 manifest.
  - `windows_update_comes_from_release_latest_json`: release 0.3.0 plus env 0.2.4 gives the 0.3.0 url and signature for `windows/x86_64/0.2.4`.
  - `darwin_update_for_both_arches`: `darwin/aarch64/0.2.9` and `darwin/x86_64/0.2.9` both get the 0.3.0 darwin entries, and `darwin/aarch64/0.3.0` gives `null`.
- [ ] **Step 2:** Run `npx vitest run modules/print-agent`. Expected: FAIL.
- [ ] **Step 3:** Implement `releases.ts` (GitHub API `https://api.github.com/repos/brand21st/ojh/releases?per_page=30`, optional `GITHUB_TOKEN` bearer, 5 s timeout), and make the updater async, merging release and env by the higher version. Update the route to `await`.
- [ ] **Step 4:** Implement the `latest` and `download` routes. `lib/print-agent/download.ts` keeps the 0.2.4 constants as the fallback. The buttons fetch `/api/v1/public/print-agent/latest` with react-query (initial data = constants), enable Mac only when `mac` is non-null, and link to the `download/{platform}` routes. Page copy: system requirements "Windows 10 or 11, 64-bit · macOS 11 or later (Apple Silicon and Intel)". The Mac FAQ answer becomes "Yes — download for Mac above. Open the .dmg and drag PostBus Print Agent to Applications." once the Mac release is live; until then it stays "on its way", chosen by availability at render time.
- [ ] **Step 5:** Run `npx vitest run modules/print-agent`. Expected: PASS. Then run tsc and eslint in the worktree (scratch config, as in the 0.2.4 release). Expected: 0 errors.
- [ ] **Step 6:** Commit "Serve Print Agent downloads and updates from the newest promoted GitHub release."

### Task 5: First release (needs the user's GitHub secrets)

- [ ] **Step 1:** Give the user the exact secrets list and how to make each value: export the Developer ID Application certificate as `.p12` and base64 it, create an app-specific password at appleid.apple.com, find the Team ID, paste the contents of `.tauri/signing.key`, and pick a random `KEYCHAIN_PASSWORD`. Wait until they confirm the secrets are added.
- [ ] **Step 2:** Tag `print-agent-v0.3.0` on the branch head and push the tag. Expected: the `release` job creates a prerelease with all assets listed in Task 3.
- [ ] **Step 3:** Download `latest.json` and verify each `.sig` against the public key (same Python ed25519 check as for 0.2.4). Check the `.dmg` is notarized: CI runs `spctl -a -vv -t install` and `xcrun stapler validate` on the app, and both pass.
- [ ] **Step 4:** Tell the user the release is waiting as a pre-release, and how to test it on their Mac and PC before unticking "pre-release".

### Task 6: Deploy web and promote

- [ ] **Step 1:** Cut `release/print-agent-mac-on-<prod sha>` from the current prod commit plus the Task 4 commit. Run tsc and eslint, push, pin Coolify `git_commit_sha`, and deploy. Ask the user first; never deploy while another deploy is running.
- [ ] **Step 2:** Verify: `/api/v1/public/print-agent/latest` still says 0.2.4 while 0.3.0 is a pre-release, and `/print-agent` shows Mac as "coming soon".
- [ ] **Step 3:** After the user promotes the release, verify within 10 minutes that `/latest` says 0.3.0 with both assets, `updater/windows/x86_64/0.2.4` and `updater/darwin/aarch64/0.2.9` return 0.3.0 manifests whose signatures verify, and the Mac button downloads the `.dmg`.
- [ ] **Step 4:** Update memory `print-agent-downloads.md` and the spec status.
