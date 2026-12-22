# JuBrowse 6.0

**JuBrowse 6.0** is a cross-platform Electron browser by JuGroup.

- Website: https://jumix25.github.io/JuBrowse/
- Repository: https://github.com/jumix25/JuBrowse
- Releases: https://github.com/jumix25/JuBrowse/releases

## Desktop app

The app lives in `desktop/`.

```bash
cd desktop
npm install
npm start
```

Requires Node.js 22+.

## Build pipeline

GitHub Actions workflow: `.github/workflows/jubrowse6-release.yml`.

- Windows: NSIS `.exe` installer (x64 and ARM64)
- macOS: `.dmg` and ZIP containing the `.app` (Intel and Apple Silicon)
- Linux: `.AppImage` (x64)

A tagged release matching `v6.0.0` triggers builds for all platforms and publishes a GitHub release. Manually running the workflow uploads build artifacts to the Actions run.

## Status and security

This is the first stable release, not yet a fully-featured production browser. Chrome Web Store installation and a real network adblocker are not implemented. The sandbox uses a separate non-persistent Electron session, not a complete OS-level isolation boundary. Do not rely on it to safely open malware or highly suspicious sites.

Features include a configurable home page, light/dark theme, PNG background selection, custom shortcuts, Homelab alias `homelab:PORT`, and early game demos. Some game experiences remain incomplete.
