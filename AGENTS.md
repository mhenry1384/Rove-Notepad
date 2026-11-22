# AGENTS.md

Rove Notepad is a plain-text editor for Windows built with Tauri 2. The frontend is plain HTML, CSS and JavaScript in `src/`. The Rust backend is in `src-tauri/`. See `README.md` for features and development commands.

## Release builds

Every time you do a release build (`pnpm build`), first run `git status`. If there are uncommitted changes, increment the build number before building:

- Bump the patch version (for example `0.1.1` → `0.1.2`).
- Keep the version the same in all three places: `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.
- `src-tauri/Cargo.lock` picks up the new version during the build. Keep that change.

If the working tree is clean, build without changing the version.

Do a release build after every change the user asks for, without asking first. If the build can't overwrite `rove-notepad.exe` because the app is running, close the app (`taskkill /F /IM rove-notepad.exe`) and build again. The user saves their work before asking for changes, so closing it is safe.

After a successful release build, commit all the changes (including the version bump and `Cargo.lock`) and push to the remote, without asking first.

## Debug Builds

- Don't build debug versions (`pnpm tauri dev`, `cargo build`, `cargo run`, or anything else that
  writes to `src-tauri/target/debug/`) unless the user explicitly asks for one, or you need a debug
  build to track down an issue. Use release builds otherwise.
