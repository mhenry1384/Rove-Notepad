use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};

const MAX_HITS: usize = 20_000;
const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_LINE_CHARS: usize = 1_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LineHit {
    line: usize,
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileHits {
    path: String,
    hits: Vec<LineHit>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchResults {
    files: Vec<FileHits>,
    files_searched: usize,
    total_hits: usize,
    truncated: bool,
}

/// Files named on the command line, e.g. when Windows opens a .txt file with
/// this app. Relative paths are resolved against `cwd`.
fn file_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| {
            let path = PathBuf::from(&arg);
            if path.is_absolute() { path } else { cwd.join(path) }
        })
        .filter(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

#[tauri::command]
fn startup_files() -> Vec<String> {
    let cwd = std::env::current_dir().unwrap_or_default();
    file_args(std::env::args().skip(1), &cwd)
}

/// The paths that still name a file, in the same order.
#[tauri::command]
fn existing_files(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|path| Path::new(path).is_file()).collect()
}

const UTF8: &str = "utf-8";
const WINDOWS_1252: &str = "windows-1252";

/// What Windows-1252 bytes 0x80-0x9F stand for. The five bytes it leaves
/// undefined map to the matching C1 control, as browsers do.
const WINDOWS_1252_HIGH: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

fn decode_windows_1252(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&byte| match byte {
            0x80..=0x9F => WINDOWS_1252_HIGH[(byte - 0x80) as usize],
            _ => byte as char,
        })
        .collect()
}

/// None if some character has no Windows-1252 byte.
fn encode_windows_1252(text: &str) -> Option<Vec<u8>> {
    text.chars()
        .map(|c| match c as u32 {
            code @ (0..=0x7F | 0xA0..=0xFF) => Some(code as u8),
            _ => WINDOWS_1252_HIGH
                .iter()
                .position(|&high| high == c)
                .map(|index| 0x80 + index as u8),
        })
        .collect()
}

#[derive(Serialize)]
struct TextFile {
    text: String,
    encoding: &'static str,
}

/// Text that isn't valid UTF-8 is almost always an older Windows file, so read
/// it as Windows-1252 the way Notepad does.
#[tauri::command]
fn read_text_file(path: String) -> Result<TextFile, String> {
    let bytes = fs::read(&path).map_err(|error| error.to_string())?;
    Ok(match String::from_utf8(bytes) {
        Ok(text) => TextFile { text, encoding: UTF8 },
        Err(error) => TextFile {
            text: decode_windows_1252(error.as_bytes()),
            encoding: WINDOWS_1252,
        },
    })
}

/// Saves in the file's own encoding, falling back to UTF-8 when the text has
/// characters Windows-1252 can't hold. Returns the encoding written.
#[tauri::command]
fn write_text_file(path: String, contents: String, encoding: String) -> Result<&'static str, String> {
    let (bytes, written) = match encoding.as_str() {
        WINDOWS_1252 => match encode_windows_1252(&contents) {
            Some(bytes) => (bytes, WINDOWS_1252),
            None => (contents.into_bytes(), UTF8),
        },
        _ => (contents.into_bytes(), UTF8),
    };
    fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(written)
}

#[tauri::command]
async fn find_in_files(
    query: String,
    directory: String,
    filters: String,
) -> Result<SearchResults, String> {
    tauri::async_runtime::spawn_blocking(move || search(&query, &directory, &filters))
        .await
        .map_err(|error| error.to_string())?
}

fn search(query: &str, directory: &str, filters: &str) -> Result<SearchResults, String> {
    if query.is_empty() {
        return Err("Enter some text to find.".into());
    }
    let root = Path::new(directory);
    if !root.is_dir() {
        return Err(format!("\"{directory}\" isn't a folder."));
    }

    let mut patterns: Vec<String> = filters
        .split(|c: char| c == ';' || c == ',' || c.is_whitespace())
        .filter(|pattern| !pattern.is_empty())
        .map(str::to_lowercase)
        .collect();
    if patterns.is_empty() {
        patterns.push("*".into());
    }

    let mut results = SearchResults {
        files: Vec::new(),
        files_searched: 0,
        total_hits: 0,
        truncated: false,
    };
    let needle = query.to_lowercase();
    let mut pending = vec![root.to_path_buf()];

    while let Some(dir) = pending.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());

        let mut subdirectories = Vec::new();
        for entry in entries {
            // Don't follow symlinks, so a link back up the tree can't loop forever.
            let Ok(file_type) = entry.file_type() else { continue };
            if file_type.is_dir() {
                subdirectories.push(entry.path());
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !patterns.iter().any(|pattern| wildcard_match(pattern, &name)) {
                continue;
            }
            if entry.metadata().map_or(true, |meta| meta.len() > MAX_FILE_BYTES) {
                continue;
            }
            let Ok(bytes) = fs::read(entry.path()) else { continue };
            results.files_searched += 1;
            if bytes[..bytes.len().min(8_000)].contains(&0) {
                continue; // Looks binary.
            }

            let text = String::from_utf8_lossy(&bytes);
            if !text.to_lowercase().contains(&needle) {
                continue;
            }
            let mut hits = Vec::new();
            for (index, line) in text.lines().enumerate() {
                if line.to_lowercase().contains(&needle) {
                    hits.push(LineHit {
                        line: index + 1,
                        text: line.chars().take(MAX_LINE_CHARS).collect(),
                    });
                    results.total_hits += 1;
                    if results.total_hits >= MAX_HITS {
                        results.truncated = true;
                        break;
                    }
                }
            }
            if !hits.is_empty() {
                results.files.push(FileHits {
                    path: entry.path().to_string_lossy().into_owned(),
                    hits,
                });
            }
            if results.truncated {
                return Ok(results);
            }
        }
        // Reverse so subfolders come off the stack in alphabetical order.
        pending.extend(subdirectories.into_iter().rev());
    }
    Ok(results)
}

/// Matches `*` (any run of characters) and `?` (one character).
fn wildcard_match(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let name: Vec<char> = name.chars().collect();
    let (mut p, mut n) = (0, 0);
    let mut backtrack: Option<(usize, usize)> = None;
    while n < name.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            backtrack = Some((p, n));
            p += 1;
        } else if let Some((star, matched)) = backtrack {
            p = star + 1;
            n = matched + 1;
            backtrack = Some((star, matched + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|&c| c == '*')
}

#[cfg(test)]
mod tests {
    use super::{decode_windows_1252, encode_windows_1252, search, wildcard_match};
    use std::fs;

    #[test]
    fn windows_1252_round_trips() {
        let bytes = b"jalape\xF1o \x93quoted\x94 \x80";
        let text = decode_windows_1252(bytes);
        assert_eq!(text, "jalape\u{F1}o \u{201C}quoted\u{201D} \u{20AC}");
        assert_eq!(encode_windows_1252(&text).unwrap(), bytes);
        assert!(encode_windows_1252("\u{4E2D}").is_none());
    }

    #[test]
    fn searches_subfolders_case_insensitively() {
        let root = std::env::temp_dir().join(format!("rove-search-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.txt"), "nothing here\r\nI WAS better than you\r\n").unwrap();
        fs::write(root.join("sub").join("b.txt"), "line one\nwas Better twice, was better\n").unwrap();
        fs::write(root.join("c.md"), "was better").unwrap();
        fs::write(root.join("d.txt"), b"was better\0binary").unwrap();

        let results = search("was better", root.to_str().unwrap(), "*.txt").unwrap();
        fs::remove_dir_all(&root).unwrap();

        assert_eq!(results.files_searched, 3);
        assert_eq!(results.total_hits, 2);
        assert_eq!(results.files.len(), 2);
        assert_eq!(results.files[0].hits[0].line, 2);
        assert_eq!(results.files[0].hits[0].text, "I WAS better than you");
        assert!(results.files[1].path.ends_with("b.txt"));
        assert_eq!(results.files[1].hits[0].line, 2);
    }

    #[test]
    fn wildcards() {
        assert!(wildcard_match("*.txt", "quotes 05.txt"));
        assert!(!wildcard_match("*.txt", "quotes.txt.bak"));
        assert!(wildcard_match("quotes ??.*", "quotes 05.txt"));
        assert!(wildcard_match("*", "anything"));
        assert!(!wildcard_match("*.md", "readme.txt"));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Opening another file while the app is running adds a tab to the
        // existing window instead of starting a second copy.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let files = file_args(argv.into_iter().skip(1), Path::new(&cwd));
            let _ = app.emit("open-files", files);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            startup_files,
            existing_files,
            read_text_file,
            write_text_file,
            find_in_files
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
