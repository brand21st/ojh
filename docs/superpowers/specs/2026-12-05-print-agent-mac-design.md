# PostBus Print Agent — Windows + Mac, automated builds, download pages

Date: 2026-12-05
Status: Draft for approval

## Intent

Merchants pack orders on Windows PCs and Macs. Today the PostBus Print Agent (Tauri app in `print-agent-desktop/`, v0.2.3) only runs on Windows and has no public download link. The goal is one finished agent that:

- runs on **Windows and macOS**,
- prints PostBus label PDFs to **any printer installed in the operating system** (USB, network, Wi-Fi, shared, thermal label printers with a driver),
- is **built, signed, tested and published automatically** on every release, with no manual build on the user's PC,
- can be downloaded from a new **"PostBus Print Agent" page on the landing site** and from **Dashboard → Settings → Printing**.

## Goals

1. macOS build of the existing app (Apple Silicon + Intel, one universal app), signed with the user's Apple Developer ID and notarized, shipped as a `.dmg`.
2. Windows build unchanged in behaviour, still NSIS installer.
3. GitHub Actions workflow that, on a `print-agent-v*` tag, builds both, runs all tests on both OSes (including a real print to a virtual printer), and publishes a GitHub Release with installers + signed updater artifacts + `latest.json`.
4. Web app reads the newest `print-agent-v*` release to serve (a) auto-update manifests for both OSes and (b) stable download links — no web redeploy per agent version.
5. Landing page `/print-agent` with Windows and Mac download buttons.
6. Download card in Settings → Printing, above the existing paired-devices card.

## Non-goals

- Printers with no OS driver (raw ZPL/EPL-only devices, Bluetooth-only mobile printers). If the OS can print a PDF to it, we support it.
- Linux build.
- Windows code signing (installer stays unsigned for now; SmartScreen warning remains). Can be added later without design change.
- Changes to pairing, job queue, or label generation APIs.
- The old Node agent in `print-agent/` (left as is).

## Anti-goals (would be a failure even if it "works")

- Mac app that Gatekeeper blocks or that asks for "Open anyway".
- Any regression for current Windows merchants (pairing lost, labels misprinted, auto-update broken).
- Download buttons that point to a hard-coded version and silently go stale.
- Signing secrets committed to the repo.

## Constraints

- macOS binaries cannot be built on the user's Windows PC → CI on GitHub-hosted `macos-latest` runners. Repo `brand21st/ojh` is public, so release assets are publicly downloadable.
- Updater signing key already exists locally at `print-agent-desktop/.tauri/signing.key` (public key in `tauri.conf.json`). Must be reused, not regenerated, or existing installs stop updating.
- Existing update endpoint: `/api/v1/public/print-agent/updater/{target}/{arch}/{currentVersion}` (`modules/print-agent/updater.ts`), currently Windows-only and env-var driven.
- Server already accepts any `platform` string at pairing (`lib/api/v1/print-devices.ts`).
- Production safety rules from memory: no deploy or prod mutations without explicit approval.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Extend the existing Tauri app with macOS code paths; one CI matrix builds both | One codebase, shared pairing/queue/updater/UI. Mac bugs debugged via CI runs (slower loop). |
| B | Separate native Swift Mac app | Most native feel, but every feature built twice and pairing/updater rewritten. |
| C | Package the old Node script for both OSes | Fast, but no window, tray, pairing UI, or auto-update — a regression for Windows users. |

User picked **A**.

## Design

### 1. Desktop app (`print-agent-desktop/src-tauri`)

Platform split behind `#[cfg(target_os = ...)]`. Windows *behaviour* stays the same, but Windows files are touched: `windows`/`windows-sys` move to `[target.'cfg(windows)'.dependencies]` in `Cargo.toml`, Windows-only functions get `cfg` gates, and `pairing.rs` stops hard-coding `"platform": "windows"`.

| Module | Windows (existing) | macOS (new) |
|---|---|---|
| `printers.rs` | `EnumPrintersW` | CUPS: `lpstat -e` / `lpstat -d` / `lpstat -v` (or `cupsGetDests` via FFI — builder's call). Same `PrinterInfo` shape; USB label from device URI starting `usb://`. |
| `print_pdf.rs` | `Windows.Data.Pdf` render → GDI driver | `lp -d <printer> -n <copies> -o media=Custom.<w>x<h>in -o fit-to-page [-o landscape] <file.pdf>`; job id parsed from `request id is <printer>-<n>`. No rasterising — CUPS prints the PDF natively. |
| `credentials.rs` | Windows Credential Manager | macOS Keychain (`security-framework` or `keyring` crate). |
| `pairing.rs` | `platform: "windows"` | `platform: "macos"`, `osVersion` from `sw_vers`. |
| Tray | Windows tray | Menu-bar icon (Tauri tray works on macOS). |

Shared logic that stays OS-agnostic: `paper_inches`, `apply_orientation`, retry classification, job queue loop, diagnostics, toasts (macOS notifications via existing notification plugin).

**My call:** add `tauri-plugin-autostart` on both OSes, on by default, toggle in the app's settings — an agent that is not running when packing starts silently drops auto-printing.

**Bundle config:** `bundle.targets` becomes `["nsis", "dmg", "app"]`; add `bundle.macOS` (minimumSystemVersion `11.0`, signing identity from env, hardened runtime). Version bumps to **0.3.0**. Build macOS as `universal-apple-darwin`.

### 2. CI (`.github/workflows/print-agent.yml`)

- Triggers: push of tag `print-agent-v*` (release) and pull requests touching `print-agent-desktop/**` (test only, no publish).
- Matrix: `windows-latest`, `macos-latest`.
- Steps per OS: install Node + Rust → `npm ci` → typecheck/build frontend → `cargo test` → print integration test (below) → `tauri-action` build (signing on tag only).
- macOS signing/notarization via `tauri-action` env: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (app-specific), `APPLE_TEAM_ID`. Updater: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The user adds these as GitHub repo secrets themselves.
- Publish: one GitHub Release per tag containing the NSIS `.exe`, the universal `.dmg`, updater bundles + `.sig`, and `latest.json`. Asset names come from `productName` ("PostBus Print Agent"; GitHub turns spaces into dots), so the web side finds installers by extension/platform in `latest.json` and the release asset list, never by a hard-coded file name.

### 3. Automated tests

1. **Rust unit tests** (existing + new) run on both OSes: printer parsing (fixture `lpstat` output), `lp` argument building, job-id parsing, keychain round-trip (macOS), paper/orientation.
2. **Real print integration test** (`cargo test --features print-it`, run in CI):
   - Windows: print the test label to "Microsoft Print to PDF" with `DOCINFOW.lpszOutput` pointing at a temp file; assert the file exists and is a non-empty PDF.
   - macOS: create a CUPS queue writing to a file (`lpadmin` with a file/`cups-pdf`-style backend — builder picks the mechanism that works on GitHub runners); print; assert output exists and the job completed (`lpstat -W completed`).
3. **Agent end-to-end against a mock PostBus server** (small local HTTP server in the test): pair → receive queued job → download PDF → print to the virtual printer → acknowledge. Proves the full loop on both OSes.
4. **Web tests (vitest):** updater resolution for `windows/x86_64`, `darwin/aarch64`, `darwin/x86_64`; release lookup + caching + env fallback; download redirect route.

A release is only published if every job passes on both OSes.

### 4. Web: release lookup, updater, downloads

New `modules/print-agent/releases.ts`:
- Fetch GitHub releases for `brand21st/ojh`, pick the newest non-draft, non-prerelease tag matching `print-agent-v*`, read its `latest.json`. Cache ~10 min (Next fetch revalidate). Optional `GITHUB_TOKEN` env for rate limit; unauthenticated works (60 req/h ≫ needs with caching).
- Fallback: existing `PRINT_AGENT_UPDATE_*` env vars, used only when GitHub is unreachable or has no promoted release; if both exist, the higher version wins. (My call.)
- Repo `brand21st/ojh` is public (verified: unauthenticated GitHub API returns 200), so assets download without auth.

Changes:
- `resolvePrintAgentUpdate` supports `windows/x86_64` and `darwin/{aarch64,x86_64}` from `latest.json` platforms.
- New route `GET /api/v1/public/print-agent/download/{windows|mac}` → 302 to the current installer asset; also `GET /api/v1/public/print-agent/latest` → `{ version, publishedAt, windows: {url,size}, mac: {url,size} }` for the UI.

### 5. Landing page `/print-agent` (`app/(site)/(marketing)/print-agent/page.tsx`)

Sections, matching existing marketing styling:
1. Hero: "PostBus Print Agent — labels print themselves." Two buttons: **Download for Windows** / **Download for Mac**; the one matching the visitor's OS is primary. Version number + "Windows 10/11 (64-bit) · macOS 11+ (Apple Silicon & Intel)".
2. How it works: Install → Pair with the code in Settings → Printing → Labels print automatically when booked.
3. Works with your printers: USB, network, Wi-Fi, thermal label printers (TVS, TSC, Zebra, etc. with their driver installed), A4/A6/4×6.
4. FAQ: is it safe, does the PC need to stay on, Windows SmartScreen note ("More info → Run anyway"), updates are automatic.
5. Links from the main navbar/footer and from `features`.

### 6. Settings → Printing (`components/dashboard/print-agent-download.tsx`)

New card rendered above `<PrintAgentDevices />`: title "Install PostBus Print Agent", both download buttons (OS-detected primary), current version, link to `/print-agent` for setup help. In the devices list, show an "Update available" badge when a device's `agentVersion` is older than the latest release (it will auto-update; badge is informational).

### 7. Rollout

1. Merge code; user adds GitHub secrets.
2. Tag `print-agent-v0.3.0` → CI builds, tests, publishes.
3. Install the Mac DMG on a real Mac and the Windows installer over 0.2.3 on a real PC; pair and print one label each (manual smoke — the only step CI cannot do: physical printer).
4. Deploy web (with user approval) → landing page, Settings card and Mac updater go live; existing Windows 0.2.3 installs auto-update to 0.3.0.

## Decided by the user

- Approach A (extend existing Tauri app).
- Mac app signed + notarized with the user's Apple Developer account.

## Calls I made (correct any)

- Host downloads on GitHub Releases of the public repo.
- One universal Mac app, macOS 11+.
- Version 0.3.0; autostart added on both OSes, on by default.
- Windows stays unsigned for now.
- Web reads releases dynamically with env-var fallback.

## Left to the builder

- `lpstat` parsing vs CUPS FFI; keychain crate choice.
- Exact virtual-printer mechanism on the macOS runner.
- Visual details of the landing page and Settings card within existing design system.

## Decisions (user chose "use the defaults", 2026-12-07)

1. **Release gate:** CI publishes each tag as a GitHub *pre-release*. postbus.in ignores pre-releases, so a version reaches merchants and download buttons only after the user unticks "pre-release" on GitHub.
2. **Mac signing:** Developer ID Application certificate + Apple ID with app-specific password + Team ID, stored as GitHub secrets by the user.
3. **Updater key:** `.tauri/signing.key` has an empty password (confirmed when building 0.2.4), so 0.2.x installs keep auto-updating.
4. **Mac label size:** like the Windows 0.2.4 fix, the Mac agent picks the printer driver's own page size (from `lpoptions -l`) closest to the label and lets CUPS fit the PDF to it, so picky thermal drivers never get a custom size they ignore. (My call: this replaces "rasterise ourselves" with the same driver-form approach that fixed Windows; same outcome, far less code.)

Since this spec: 0.2.4 Windows, `/print-agent`, the Settings download card and env-driven auto-update are live (prod ffa1284). Plan: `docs/superpowers/plans/2026-12-07-print-agent-mac.md`.
