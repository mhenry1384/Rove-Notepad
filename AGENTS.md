# AGENTS.md

Rove Notepad is a plain-text editor for Windows built with Tauri 2. The frontend is plain HTML, CSS and JavaScript in `src/`. The Rust backend is in `src-tauri/`. See `README.md` for features and development commands.

## Release builds

Every time you do a release build (`npm run build`), first run `git status`. If there are uncommitted changes, increment the build number before building:

- Bump the patch version (for example `0.1.1` → `0.1.2`).
- Keep the version the same in all three places: `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.
- `src-tauri/Cargo.lock` picks up the new version during the build. Keep that change.

If the working tree is clean, build without changing the version.
