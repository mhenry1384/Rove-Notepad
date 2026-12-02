# Rove Notepad

Read and follow the shared rules in [../../dotfiles/AGENTS.md](../../dotfiles/AGENTS.md) first (git, release builds, version bumps, installers, debug builds). This file only has what is specific to this project.

Rove Notepad is a plain-text editor for Windows built with Tauri 2. The frontend is plain HTML, CSS and JavaScript in `src/`. The Rust backend is in `src-tauri/`. See `README.md` for features and development commands.

## Release builds

- Build with `pnpm build`.
- Version scheme: bump the patch version (for example `0.1.1` -> `0.1.2`), not the single-integer scheme. `src-tauri/Cargo.lock` picks up the new version during the build; keep that change.
- The exe is `rove-notepad.exe`; close it with `taskkill /F /IM rove-notepad.exe` if it blocks the build. The user saves their work before asking for changes, so closing it is safe.
