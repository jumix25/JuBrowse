# JuBrowse 6.0

Cross-platform Electron app by JuGroup.

## Run locally
Requires Node.js 22+.
```bash
cd desktop
npm install
npm start
```

## Build pipeline
GitHub Actions builds a Windows NSIS installer (.exe, x64 and ARM64), macOS (.dmg and .zip containing the .app, Intel and Apple Silicon), and a Linux AppImage (x64). Pushing tag `v6.0.0` triggers the build and uploads assets to the GitHub Release titled **JuBrowse 6.0**. A manually triggered workflow creates downloadable build artifacts only.

## Current limitations
- Chrome Web Store extension installation is not implemented.
- The adblock setting is not a functioning network filter yet.
- Sandbox uses a separate non-persistent Electron session; it is not an OS-level security boundary.
