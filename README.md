# Rove Notepad

A small plain-text editor for Windows, built with [Tauri 2](https://tauri.app/). The frontend is plain HTML, CSS and JavaScript in `src/`. The Rust side in `src-tauri/` reads and writes files and runs Find in Files.

## Features

- Tabs. Each tab keeps its own undo history, cursor and scroll position.
- Opens and saves UTF-8 files, keeping the file's line endings (CRLF or LF) and byte-order mark.
- Find and replace in the current file.
- Find in Files: a case-insensitive search through a folder and its subfolders, filtered by file name (for example `*.txt;*.md`). Results open in a pane at the bottom of the window. Double-click a result, or select it and press Enter, to open the file at that line. The last 5 filters and directories you used are remembered.
- Word wrap toggle, remembered between runs.
- Asks before closing a tab or quitting the app with unsaved changes.

## Shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+N / Ctrl+O / Ctrl+S | New, open, save |
| Ctrl+W | Close tab |
| Ctrl+F / Ctrl+H | Find / replace |
| F3 / Shift+F3 | Next / previous match |
| Ctrl+Shift+F | Find in Files |
| Alt+Z | Toggle word wrap |

## Development

Requires Node.js and a Rust toolchain.

```sh
npm install
npm run dev      # run the app with hot reload
npm run build    # build an installer
cd src-tauri && cargo test
```
