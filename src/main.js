import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message as showMessage, open, save } from "@tauri-apps/plugin-dialog";

const tabsEl = document.querySelector("#tabs");
const editorsEl = document.querySelector("#editors");
const emptyStateEl = document.querySelector("#empty-state");
const statusEl = document.querySelector("#document-status");
const cursorStatusEl = document.querySelector("#cursor-status");
const sizeStatusEl = document.querySelector("#size-status");
const sizeDividerEl = document.querySelector("#size-divider");
const closeDialogEl = document.querySelector("#close-dialog");
const quitDialogEl = document.querySelector("#quit-dialog");
const wrapButtonEl = document.querySelector("#wrap-button");

const findBarEl = document.querySelector("#find-bar");
const findInputEl = document.querySelector("#find-input");
const replaceInputEl = document.querySelector("#replace-input");
const matchCaseEl = document.querySelector("#match-case");
const findCountEl = document.querySelector("#find-count");

const fifDialogEl = document.querySelector("#fif-dialog");
const fifQueryEl = document.querySelector("#fif-query");
const fifFiltersEl = document.querySelector("#fif-filters");
const fifDirectoryEl = document.querySelector("#fif-directory");
const resultsPaneEl = document.querySelector("#results-pane");
const resultsTitleEl = document.querySelector("#results-title");
const resultsBodyEl = document.querySelector("#results-body");

const RECENT_LIMIT = 5;
const RECENT_FILTERS_KEY = "rove.findInFiles.filters";
const RECENT_DIRECTORIES_KEY = "rove.findInFiles.directories";
const WRAP_KEY = "rove.wordWrap";
const RECENT_FILES_KEY = "rove.recentFiles";
const RECENT_FILES_LIMIT = 10;

const documents = [];
let activeDocumentId = null;
let nextDocumentId = 1;
let pendingCloseId = null;
let wordWrap = readStorage(WRAP_KEY) === "true";
let lastResultsQuery = "";

// ---------------------------------------------------------------------------
// Storage

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not fatal: the value just won't survive a restart.
  }
}

function recentEntries(key) {
  try {
    const entries = JSON.parse(readStorage(key) ?? "[]");
    return Array.isArray(entries) ? entries.filter((entry) => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function rememberEntry(key, value) {
  const entry = value.trim();
  if (!entry) return;
  const entries = recentEntries(key).filter((item) => item.toLowerCase() !== entry.toLowerCase());
  entries.unshift(entry);
  writeStorage(key, JSON.stringify(entries.slice(0, RECENT_LIMIT)));
}

// ---------------------------------------------------------------------------
// Documents and tabs

function activeDocument() {
  return documents.find((document) => document.id === activeDocumentId) ?? null;
}

function isDirty(file) {
  return file.editor.value !== file.savedText;
}

function fileName(path) {
  return path.split(/[\\/]/).pop() || path;
}

function samePath(a, b) {
  const normalize = (path) => path.replace(/\//g, "\\").toLowerCase();
  return a !== null && b !== null && normalize(a) === normalize(b);
}

function createEditor(file, text) {
  const editor = document.createElement("textarea");
  editor.className = "editor";
  editor.setAttribute("aria-label", "File contents");
  editor.spellcheck = false;
  editor.autocomplete = "off";
  editor.setAttribute("autocapitalize", "off");
  editor.wrap = wordWrap ? "soft" : "off";
  editor.value = text;
  // Setting value leaves the caret at the end; start at the top like other editors.
  editor.setSelectionRange(0, 0);
  editor.hidden = true;

  editor.addEventListener("input", () => {
    lastInputAt = performance.now();
    scheduleEditorRefresh();
    scheduleSizeStatus();
  });
  for (const type of ["keyup", "click", "select"]) {
    editor.addEventListener(type, scheduleEditorRefresh);
  }
  editorsEl.append(editor);
  return editor;
}

function addDocument({ path = null, text = "", lineEnding = "\n", bom = false, encoding = "utf-8" }) {
  const file = {
    id: nextDocumentId++,
    title: path ? fileName(path) : "Untitled",
    path,
    savedText: text,
    lineEnding,
    bom,
    encoding,
    editor: null,
  };
  file.editor = createEditor(file, text);
  documents.push(file);
  return file;
}

function render() {
  tabsEl.replaceChildren();

  for (const file of documents) {
    const tab = document.createElement("button");
    tab.className = `tab${file.id === activeDocumentId ? " active" : ""}`;
    tab.dataset.documentId = String(file.id);
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(file.id === activeDocumentId));
    tab.title = file.path ?? file.title;

    const label = document.createElement("span");
    label.className = "tab-label";
    label.textContent = file.title;

    const dirty = isDirty(file);
    const marker = document.createElement("span");
    marker.className = `dirty-marker${dirty ? " visible" : ""}`;
    marker.setAttribute("aria-label", dirty ? "Unsaved changes" : "");

    const close = document.createElement("span");
    close.className = "tab-close";
    close.textContent = "×";
    close.setAttribute("role", "button");
    close.setAttribute("aria-label", `Close ${file.title}`);
    close.tabIndex = 0;
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      requestClose(file.id);
    });
    close.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
        requestClose(file.id);
      }
    });

    tab.append(label, marker, close);
    tab.addEventListener("click", () => activate(file.id));
    tabsEl.append(tab);
  }

  const current = activeDocument();
  for (const file of documents) {
    file.editor.hidden = file !== current;
  }
  editorsEl.hidden = current === null;
  emptyStateEl.hidden = current !== null;
  statusEl.textContent = current ? current.path ?? "Unsaved file" : "No file open";
  if (!current) closeFindBar();
  updateCursorStatus();
  updateSizeStatus();
  if (!findBarEl.hidden) updateFindCount();
  for (const id of ["#save-file", "#find-button", "#sort-button"]) {
    document.querySelector(id).disabled = !current;
  }
}

function activate(id) {
  activeDocumentId = id;
  render();
  activeDocument()?.editor.focus();
}

function createDocument() {
  activate(addDocument({}).id);
}

async function readDocument(path) {
  const { text: contents, encoding } = await invoke("read_text_file", { path });
  const bom = contents.startsWith("﻿");
  const body = bom ? contents.slice(1) : contents;
  return {
    path,
    bom,
    encoding,
    lineEnding: body.includes("\r\n") ? "\r\n" : "\n",
    text: body.replace(/\r\n?/g, "\n"),
  };
}

async function openPath(path) {
  const existing = documents.find((document) => samePath(document.path, path));
  const file = existing ?? addDocument(await readDocument(path));
  addRecentFile(path);
  return file;
}

async function openPaths(paths) {
  for (const path of paths) {
    try {
      activeDocumentId = (await openPath(path)).id;
    } catch (error) {
      showError(`Couldn't open ${fileName(path)}`, error);
      pruneRecentFiles();
    }
  }
  render();
  activeDocument()?.editor.focus();
}

async function openFiles() {
  try {
    const selection = await open({ multiple: true, title: "Open text files" });
    if (selection) await openPaths(selection);
  } catch (error) {
    showError("Couldn't open that file", error);
  }
}

async function saveDocument(file) {
  try {
    const path = file.path ?? await save({
      title: "Save text file",
      defaultPath: file.title === "Untitled" ? "Untitled.txt" : file.title,
    });
    if (!path) return false;

    const text = file.editor.value;
    const contents = (file.bom ? "﻿" : "") + text.replace(/\n/g, file.lineEnding);
    file.encoding = await invoke("write_text_file", { path, contents, encoding: file.encoding });
    if (!samePath(file.path, path)) addRecentFile(path);
    file.path = path;
    file.title = fileName(path);
    file.savedText = text;
    render();
    return true;
  } catch (error) {
    showError("Couldn't save that file", error);
    return false;
  }
}

function requestClose(id) {
  const file = documents.find((item) => item.id === id);
  if (!file) return;
  if (!isDirty(file)) {
    closeDocument(id);
    return;
  }

  pendingCloseId = id;
  document.querySelector("#dialog-title").textContent = `Save changes to ${file.title}?`;
  closeDialogEl.returnValue = "cancel";
  closeDialogEl.showModal();
}

function closeDocument(id) {
  const index = documents.findIndex((document) => document.id === id);
  if (index < 0) return;
  const [file] = documents.splice(index, 1);
  file.editor.remove();
  if (activeDocumentId === id) {
    activeDocumentId = documents[Math.min(index, documents.length - 1)]?.id ?? null;
  }
  render();
  activeDocument()?.editor.focus();
}

// Typing fires input, keyup and selectionchange for every key, and each one
// used to walk the whole file. Batch them into one pass per frame instead.
let refreshFrame = 0;

function scheduleEditorRefresh() {
  if (refreshFrame) return;
  refreshFrame = requestAnimationFrame(() => {
    refreshFrame = 0;
    const current = activeDocument();
    if (!current) return;
    tabsEl
      .querySelector(`.tab[data-document-id="${current.id}"] .dirty-marker`)
      ?.classList.toggle("visible", isDirty(current));
    updateCursorStatus();
    if (!findBarEl.hidden) updateFindCount();
  });
}

// The size is how big the file would be on disk if saved now: in its own
// encoding, with its own line endings and byte order mark.
function savedSize(file) {
  const text = file.editor.value;
  const crlf = file.lineEnding === "\r\n";
  const singleByte = file.encoding === "windows-1252";
  let bytes = file.bom ? 3 : 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (singleByte) {
      bytes += code === 10 && crlf ? 2 : 1;
    } else if (code < 0x80) {
      bytes += code === 10 && crlf ? 2 : 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      bytes += 4;
      index++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes.toLocaleString()} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Recounting walks the whole file, so while typing wait for a pause.
let sizeTimer = 0;

function updateSizeStatus() {
  clearTimeout(sizeTimer);
  const current = activeDocument();
  sizeStatusEl.textContent = current ? formatSize(savedSize(current)) : "";
  sizeDividerEl.hidden = !current;
}

function scheduleSizeStatus() {
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(updateSizeStatus, 300);
}

// Counts line breaks before `end` without building an array of every line.
function countLineBreaks(text, end) {
  let count = 0;
  for (let index = text.indexOf("\n"); index !== -1 && index < end; index = text.indexOf("\n", index + 1)) {
    count++;
  }
  return count;
}

function lineStartOf(text, index) {
  return index === 0 ? 0 : text.lastIndexOf("\n", index - 1) + 1;
}

function updateCursorStatus() {
  const current = activeDocument();
  if (!current) {
    cursorStatusEl.textContent = "Ln 1, Col 1";
    return;
  }
  const { editor } = current;
  const text = editor.value;
  const { selectionStart } = editor;
  const lineStart = lineStartOf(text, selectionStart);
  cursorStatusEl.textContent = `Ln ${countLineBreaks(text, lineStart) + 1}, Col ${selectionStart - lineStart + 1}`;
  updateCurrentLine();
}

// Paints a band behind the displayed row the cursor is on. With word wrap that
// is just the one visual row, not the whole logical line.
let lastInputAt = 0;
let wrappedLineTimer = 0;

function updateCurrentLine() {
  const current = activeDocument();
  if (!current) return;
  const { editor } = current;
  const style = getComputedStyle(editor);
  const lineHeight = parseFloat(style.lineHeight);
  const paddingTop = parseFloat(style.paddingTop);
  const text = editor.value;
  const caret = editor.selectionDirection === "backward" ? editor.selectionStart : editor.selectionEnd;

  let row;
  if (wordWrap) {
    // Measuring wrapped rows means laying out the file again, which is too slow
    // to do on every keystroke in a big file. While typing, leave the band where
    // it is and measure once there's a pause.
    clearTimeout(wrappedLineTimer);
    const sinceInput = performance.now() - lastInputAt;
    if (sinceInput < 300) {
      wrappedLineTimer = setTimeout(updateCurrentLine, 300 - sinceInput);
      return;
    }
    const { top } = caretPosition(editor, caret);
    row = Math.floor((top - paddingTop) / lineHeight);
  } else {
    row = countLineBreaks(text, caret);
  }
  const position = `0 ${paddingTop + row * lineHeight}px`;
  const size = `100% ${lineHeight}px`;
  if (editor.style.backgroundPosition !== position) editor.style.backgroundPosition = position;
  if (editor.style.backgroundSize !== size) editor.style.backgroundSize = size;
}

function showError(message, error) {
  console.error(message, error);
  showMessage(`${message}.\n${error}`, { title: "Rove Notepad", kind: "error" });
}

// ---------------------------------------------------------------------------
// Scrolling a textarea to a character offset

// A textarea can't report where a character sits, so lay out an invisible copy
// with identical styling and measure there. This stays correct with word wrap.
function caretPosition(editor, index) {
  return caretPositions(editor, [index])[0];
}

// Measures several offsets (in ascending order) with a single layout.
function caretPositions(editor, indices) {
  const style = getComputedStyle(editor);
  const mirror = document.createElement("div");
  for (const property of [
    "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "tabSize",
    "whiteSpace", "overflowWrap", "wordBreak",
  ]) {
    mirror.style[property] = style[property];
  }
  // Match the wrapping width without the textarea's scrollbar (it has no border).
  mirror.style.width = `${editor.clientWidth}px`;
  Object.assign(mirror.style, { position: "absolute", top: "0", left: "-99999px", visibility: "hidden", overflow: "hidden" });
  const text = editor.value;
  const markers = [];
  let last = 0;
  for (const index of indices) {
    const marker = document.createElement("span");
    marker.textContent = "​";
    mirror.append(text.slice(last, index), marker);
    markers.push(marker);
    last = index;
  }
  document.body.append(mirror);
  const positions = markers.map((marker) => ({ top: marker.offsetTop, left: marker.offsetLeft, height: marker.offsetHeight }));
  mirror.remove();
  return positions;
}

function revealSelection(editor, centered = false) {
  const { top, left, height } = caretPosition(editor, editor.selectionStart);
  const viewTop = editor.scrollTop;
  const viewBottom = viewTop + editor.clientHeight;
  if (centered || top < viewTop || top + height > viewBottom) {
    editor.scrollTop = Math.max(0, top - editor.clientHeight / 3);
  }
  if (!wordWrap) {
    const viewLeft = editor.scrollLeft;
    if (left < viewLeft + 40 || left > viewLeft + editor.clientWidth - 80) {
      editor.scrollLeft = Math.max(0, left - editor.clientWidth / 2);
    }
  }
}

function selectRange(file, start, end, centered = false) {
  file.editor.focus();
  file.editor.setSelectionRange(start, end);
  revealSelection(file.editor, centered);
  updateCursorStatus();
}

// ---------------------------------------------------------------------------
// Word wrap

function applyWordWrap() {
  editorsEl.classList.toggle("wrap", wordWrap);
  wrapButtonEl.setAttribute("aria-pressed", String(wordWrap));
  for (const file of documents) {
    file.editor.wrap = wordWrap ? "soft" : "off";
  }
}

function toggleWordWrap() {
  wordWrap = !wordWrap;
  writeStorage(WRAP_KEY, String(wordWrap));
  applyWordWrap();
  const current = activeDocument();
  if (current) {
    revealSelection(current.editor);
    updateCurrentLine();
  }
}

// ---------------------------------------------------------------------------
// Find and replace in the current file

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findMatches(text, query, matchCase) {
  if (!query) return [];
  const pattern = new RegExp(escapeRegExp(query), matchCase ? "g" : "gi");
  return [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
}

function currentMatches() {
  const current = activeDocument();
  if (!current) return [];
  return findMatches(current.editor.value, findInputEl.value, matchCaseEl.checked);
}

function updateFindCount() {
  const current = activeDocument();
  if (!current || !findInputEl.value) {
    findCountEl.textContent = "";
    findBarEl.classList.remove("no-match");
    return;
  }
  const matches = currentMatches();
  const { selectionStart, selectionEnd } = current.editor;
  const index = matches.findIndex((match) => match.start === selectionStart && match.end === selectionEnd);
  findCountEl.textContent = matches.length === 0
    ? "No results"
    : index >= 0 ? `${index + 1} of ${matches.length}` : `${matches.length} found`;
  findBarEl.classList.toggle("no-match", matches.length === 0);
}

function openFindBar(focusReplace = false) {
  const current = activeDocument();
  if (!current) return;
  const { editor } = current;
  const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
  if (selected && !selected.includes("\n")) findInputEl.value = selected;
  findBarEl.hidden = false;
  const target = focusReplace ? replaceInputEl : findInputEl;
  target.focus();
  target.select();
  updateFindCount();
}

function closeFindBar() {
  if (findBarEl.hidden) return;
  findBarEl.hidden = true;
  activeDocument()?.editor.focus();
}

function findNext(backwards = false) {
  const current = activeDocument();
  if (!current) return;
  if (findBarEl.hidden || !findInputEl.value) {
    openFindBar();
    return;
  }
  const matches = currentMatches();
  if (matches.length > 0) {
    const { selectionStart, selectionEnd } = current.editor;
    const match = backwards
      ? matches.findLast((item) => item.start < selectionStart) ?? matches.at(-1)
      : matches.find((item) => item.start >= selectionEnd && item.end > selectionStart) ?? matches[0];
    const focused = document.activeElement;
    selectRange(current, match.start, match.end);
    if (findBarEl.contains(focused)) focused.focus();
  }
  updateFindCount();
}

// execCommand is deprecated but it's the only way to edit a textarea that keeps
// the browser's undo history intact, so Ctrl+Z still undoes a replace.
function insertText(editor, text) {
  if (!document.execCommand("insertText", false, text)) {
    editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, "end");
    editor.dispatchEvent(new Event("input"));
  }
}

// Ctrl+L: delete every line the selection touches, keeping it undoable.
function deleteCurrentLines() {
  const current = activeDocument();
  if (!current) return;
  const { editor } = current;
  const text = editor.value;
  const { selectionStart } = editor;
  let selectionEnd = editor.selectionEnd;
  // A selection that ends right at the start of a line doesn't include that line.
  if (selectionEnd > selectionStart && text[selectionEnd - 1] === "\n") selectionEnd--;

  let start = selectionStart === 0 ? 0 : text.lastIndexOf("\n", selectionStart - 1) + 1;
  let end = text.indexOf("\n", selectionEnd);
  const lastLine = end === -1;
  if (lastLine) {
    // Last line: take the newline before it instead of the one after.
    end = text.length;
    if (start > 0) start--;
  } else {
    end++;
  }
  if (start === end) return;

  editor.setSelectionRange(start, end);
  if (!document.execCommand("delete")) {
    editor.setRangeText("", start, end, "start");
    editor.dispatchEvent(new Event("input"));
  }
  if (lastLine && start > 0) {
    // Land at the start of the new last line, as if the line below had moved up.
    const lineStart = editor.value.lastIndexOf("\n", start - 1) + 1;
    editor.setSelectionRange(lineStart, lineStart);
  }
  revealSelection(editor);
  updateCursorStatus();
}

// F9: sort the lines the selection touches, or the whole file when the
// selection is within one line. Case-insensitive, with numbers in numeric order
// ("item 2" before "item 10"), and undoable.
const lineCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function sortLines() {
  const current = activeDocument();
  if (!current) return;
  const { editor } = current;
  const text = editor.value;
  const { selectionStart, scrollTop, scrollLeft } = editor;
  let selectionEnd = editor.selectionEnd;
  // A selection that ends right at the start of a line doesn't include that line.
  if (selectionEnd > selectionStart && text[selectionEnd - 1] === "\n") selectionEnd--;

  const wholeFile = !text.slice(selectionStart, selectionEnd).includes("\n");
  const start = wholeFile ? 0 : lineStartOf(text, selectionStart);
  let end = wholeFile ? text.length : text.indexOf("\n", selectionEnd);
  if (end === -1) end = text.length;
  // Leave a final newline where it is rather than sorting an empty line to the top.
  if (end > start && text[end - 1] === "\n") end--;

  const block = text.slice(start, end);
  const sorted = block.split("\n").sort(lineCollator.compare).join("\n");
  if (sorted === block) return;

  editor.focus();
  editor.setSelectionRange(start, end);
  insertText(editor, sorted);
  if (wholeFile) {
    editor.setSelectionRange(selectionStart, selectionStart);
    editor.scrollTop = scrollTop;
    editor.scrollLeft = scrollLeft;
  } else {
    editor.setSelectionRange(start, end);
    revealSelection(editor);
  }
  updateCursorStatus();
}

function replaceOne() {
  const current = activeDocument();
  if (!current || !findInputEl.value) return;
  const { editor } = current;
  const selected = currentMatches().find(
    (match) => match.start === editor.selectionStart && match.end === editor.selectionEnd,
  );
  if (selected) {
    const focused = document.activeElement;
    editor.focus();
    insertText(editor, replaceInputEl.value);
    focused?.focus();
  }
  findNext();
}

function replaceAll() {
  const current = activeDocument();
  if (!current || !findInputEl.value) return;
  const { editor } = current;
  const matches = currentMatches();
  if (matches.length === 0) {
    updateFindCount();
    return;
  }
  let text = "";
  let last = 0;
  for (const match of matches) {
    text += editor.value.slice(last, match.start) + replaceInputEl.value;
    last = match.end;
  }
  text += editor.value.slice(last);

  const { scrollTop, scrollLeft } = editor;
  const focused = document.activeElement;
  editor.focus();
  editor.select();
  insertText(editor, text);
  editor.setSelectionRange(0, 0);
  editor.scrollTop = scrollTop;
  editor.scrollLeft = scrollLeft;
  focused?.focus();
  updateFindCount();
  findCountEl.textContent = `Replaced ${matches.length}`;
}

findBarEl.addEventListener("submit", (event) => {
  event.preventDefault();
  findNext();
});
findBarEl.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeFindBar();
  } else if (event.key === "Enter" && event.target === replaceInputEl) {
    event.preventDefault();
    replaceOne();
  } else if (event.key === "Enter" && event.shiftKey) {
    event.preventDefault();
    findNext(true);
  }
});
findInputEl.addEventListener("input", () => {
  // Jump to the first match at or after the cursor as you type.
  const current = activeDocument();
  const matches = currentMatches();
  if (current && matches.length > 0) {
    const from = current.editor.selectionStart;
    const match = matches.find((item) => item.start >= from) ?? matches[0];
    selectRange(current, match.start, match.end);
    findInputEl.focus();
  }
  updateFindCount();
});
matchCaseEl.addEventListener("change", updateFindCount);
document.querySelector("#find-prev").addEventListener("click", () => findNext(true));
document.querySelector("#replace-one").addEventListener("click", replaceOne);
document.querySelector("#replace-all").addEventListener("click", replaceAll);
document.querySelector("#find-close").addEventListener("click", closeFindBar);

// ---------------------------------------------------------------------------
// Find in Files

function setupCombo(input, storageKey) {
  const combo = input.closest(".combo");
  const toggle = combo.querySelector(".combo-toggle");
  const menu = combo.querySelector(".combo-menu");

  const close = () => {
    menu.hidden = true;
  };
  const show = () => {
    const entries = recentEntries(storageKey);
    menu.replaceChildren();
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "combo-empty";
      empty.textContent = "Nothing recent yet";
      menu.append(empty);
    }
    for (const entry of entries) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "combo-item";
      item.setAttribute("role", "option");
      item.textContent = entry;
      item.title = entry;
      item.addEventListener("click", () => {
        input.value = entry;
        close();
        input.focus();
      });
      menu.append(item);
    }
    menu.hidden = false;
  };

  toggle.addEventListener("click", () => {
    if (menu.hidden) {
      show();
      menu.querySelector(".combo-item")?.focus();
    } else {
      close();
      input.focus();
    }
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      show();
      menu.querySelector(".combo-item")?.focus();
    }
  });
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll(".combo-item")];
    const index = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[Math.min(index + 1, items.length - 1)]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (index <= 0) {
        close();
        input.focus();
      } else {
        items[index - 1].focus();
      }
    } else if (event.key === "Escape") {
      // Close just the menu, not the whole dialog.
      event.preventDefault();
      close();
      input.focus();
    }
  });
  combo.addEventListener("focusout", (event) => {
    if (!combo.contains(event.relatedTarget)) close();
  });
  fifDialogEl.addEventListener("close", close);
}

function openFindInFiles() {
  const current = activeDocument();
  fifQueryEl.value = "";
  if (current) {
    const { editor } = current;
    const selected = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    if (selected && !selected.includes("\n")) fifQueryEl.value = selected;
  }
  if (!fifFiltersEl.value) fifFiltersEl.value = recentEntries(RECENT_FILTERS_KEY)[0] ?? "*.txt";
  if (!fifDirectoryEl.value) fifDirectoryEl.value = recentEntries(RECENT_DIRECTORIES_KEY)[0] ?? "";
  fifDialogEl.showModal();
  fifQueryEl.focus();
  fifQueryEl.select();
}

async function browseForDirectory() {
  try {
    const directory = await open({
      directory: true,
      title: "Choose a folder to search",
      defaultPath: fifDirectoryEl.value.trim() || undefined,
    });
    if (directory) fifDirectoryEl.value = directory;
  } catch (error) {
    showError("Couldn't choose that folder", error);
  }
  fifDirectoryEl.focus();
}

function plural(count, word) {
  return `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
}

function highlighted(text, query) {
  const fragment = document.createDocumentFragment();
  let last = 0;
  for (const match of findMatches(text, query, false)) {
    fragment.append(text.slice(last, match.start));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(match.start, match.end);
    fragment.append(mark);
    last = match.end;
  }
  fragment.append(text.slice(last));
  return fragment;
}

function showResultsMessage(title, message) {
  resultsTitleEl.textContent = title;
  const note = document.createElement("div");
  note.className = "results-message";
  note.textContent = message;
  resultsBodyEl.replaceChildren(note);
  resultsPaneEl.hidden = false;
}

function renderResults(query, results) {
  lastResultsQuery = query;
  resultsTitleEl.textContent = `Search results - (${plural(results.totalHits, "hit")})`;

  const summary = document.createElement("div");
  summary.className = "result-search";
  summary.textContent = `Search "${query}" (${plural(results.totalHits, "hit")} in ${plural(results.files.length, "file")} of ${results.filesSearched.toLocaleString()} searched)`;
  resultsBodyEl.replaceChildren(summary);

  for (const file of results.files) {
    const group = document.createElement("div");
    group.className = "result-group";

    const header = document.createElement("button");
    header.type = "button";
    header.className = "result-file";
    header.setAttribute("aria-expanded", "true");
    header.textContent = `${file.path} (${plural(file.hits.length, "hit")})`;
    header.addEventListener("click", () => {
      const expanded = header.getAttribute("aria-expanded") === "true";
      header.setAttribute("aria-expanded", String(!expanded));
      lines.hidden = expanded;
    });

    const lines = document.createElement("div");
    lines.className = "result-lines";
    for (const hit of file.hits) {
      const row = document.createElement("div");
      row.className = "result-line";
      row.dataset.path = file.path;
      row.dataset.line = String(hit.line);
      const number = document.createElement("span");
      number.className = "line-number";
      number.textContent = `Line ${hit.line}:`;
      row.append(number, " ", highlighted(hit.text.trimStart(), query));
      lines.append(row);
    }
    group.append(header, lines);
    resultsBodyEl.append(group);
  }

  if (results.truncated) {
    const note = document.createElement("div");
    note.className = "results-message";
    note.textContent = `Stopped after ${results.totalHits.toLocaleString()} hits. Narrow the search to see the rest.`;
    resultsBodyEl.append(note);
  }
  resultsPaneEl.hidden = false;
  resultsBodyEl.scrollTop = 0;
}

async function runFindInFiles(event) {
  event.preventDefault();
  const query = fifQueryEl.value;
  const filters = fifFiltersEl.value.trim() || "*.*";
  const directory = fifDirectoryEl.value.trim();
  if (!query || !directory) return;

  rememberEntry(RECENT_FILTERS_KEY, filters);
  rememberEntry(RECENT_DIRECTORIES_KEY, directory);
  fifDialogEl.close();
  showResultsMessage("Search results", `Searching for "${query}" in ${directory}…`);

  try {
    renderResults(query, await invoke("find_in_files", { query, directory, filters }));
  } catch (error) {
    showResultsMessage("Search results", `Couldn't search: ${error}`);
  }
}

function selectResultRow(row) {
  resultsBodyEl.querySelector(".result-line.selected")?.classList.remove("selected");
  row.classList.add("selected");
  row.scrollIntoView({ block: "nearest" });
}

async function openResult(row) {
  const path = row.dataset.path;
  const lineNumber = Number(row.dataset.line);
  try {
    const file = await openPath(path);
    activeDocumentId = file.id;
    render();

    const text = file.editor.value;
    let start = 0;
    for (let line = 1; line < lineNumber && start >= 0; line++) {
      start = text.indexOf("\n", start) + 1 || -1;
    }
    if (start < 0) start = text.length;
    const lineEnd = text.indexOf("\n", start) === -1 ? text.length : text.indexOf("\n", start);
    const match = findMatches(text.slice(start, lineEnd), lastResultsQuery, false)[0];
    if (match) {
      selectRange(file, start + match.start, start + match.end, true);
    } else {
      selectRange(file, start, start, true);
    }
  } catch (error) {
    showError("Couldn't open that file", error);
  }
}

resultsBodyEl.addEventListener("click", (event) => {
  const row = event.target.closest(".result-line");
  if (row) selectResultRow(row);
});
resultsBodyEl.addEventListener("dblclick", (event) => {
  const row = event.target.closest(".result-line");
  if (row) openResult(row);
});
resultsBodyEl.addEventListener("keydown", (event) => {
  const rows = [...resultsBodyEl.querySelectorAll(".result-lines:not([hidden]) .result-line")];
  if (rows.length === 0) return;
  const index = rows.findIndex((row) => row.classList.contains("selected"));
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = event.key === "ArrowDown" ? Math.min(index + 1, rows.length - 1) : Math.max(index - 1, 0);
    selectResultRow(rows[next]);
  } else if (event.key === "Enter" && index >= 0) {
    event.preventDefault();
    openResult(rows[index]);
  }
});
document.querySelector("#results-close").addEventListener("click", () => {
  resultsPaneEl.hidden = true;
  activeDocument()?.editor.focus();
});

setupCombo(fifFiltersEl, RECENT_FILTERS_KEY);
setupCombo(fifDirectoryEl, RECENT_DIRECTORIES_KEY);
document.querySelector("#fif-form").addEventListener("submit", runFindInFiles);
document.querySelector("#fif-browse").addEventListener("click", browseForDirectory);
document.querySelector("#fif-cancel").addEventListener("click", () => fifDialogEl.close());

// ---------------------------------------------------------------------------
// Recent files

const recentButtonEl = document.querySelector("#recent-button");
const recentMenuEl = document.querySelector("#recent-menu");

function storeRecentFiles(list) {
  writeStorage(RECENT_FILES_KEY, JSON.stringify(list.slice(0, RECENT_FILES_LIMIT)));
}

function addRecentFile(path) {
  storeRecentFiles([path, ...recentEntries(RECENT_FILES_KEY).filter((item) => !samePath(item, path))]);
}

// Drops files that were deleted or moved since they were opened.
async function pruneRecentFiles() {
  const list = recentEntries(RECENT_FILES_KEY);
  if (list.length === 0 || !("__TAURI_INTERNALS__" in window)) return list;
  try {
    const existing = await invoke("existing_files", { paths: list });
    // Keep anything opened while the check was running.
    const current = recentEntries(RECENT_FILES_KEY).filter(
      (path) => existing.some((item) => samePath(item, path)) || !list.some((item) => samePath(item, path)),
    );
    storeRecentFiles(current);
    return current;
  } catch {
    return list;
  }
}

function closeRecentMenu() {
  recentMenuEl.hidden = true;
  recentButtonEl.setAttribute("aria-expanded", "false");
}

async function openRecentMenu() {
  const list = await pruneRecentFiles();
  recentMenuEl.replaceChildren();
  if (list.length === 0) {
    const empty = document.createElement("button");
    empty.className = "recent-item";
    empty.type = "button";
    empty.disabled = true;
    empty.textContent = "No recent files";
    recentMenuEl.append(empty);
  }
  for (const path of list) {
    const item = document.createElement("button");
    item.className = "recent-item";
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.title = path;
    const parts = path.split(/[\\/]/);
    const name = document.createElement("span");
    name.textContent = parts.pop();
    const folder = document.createElement("span");
    folder.className = "recent-path";
    folder.textContent = parts.join(path.includes("\\") ? "\\" : "/");
    item.append(name, folder);
    item.addEventListener("mousedown", (event) => event.preventDefault());
    item.addEventListener("click", () => {
      closeRecentMenu();
      openPaths([path]);
    });
    recentMenuEl.append(item);
  }
  if (list.length > 0) {
    const divider = document.createElement("div");
    divider.className = "recent-divider";
    const clear = document.createElement("button");
    clear.className = "recent-item";
    clear.type = "button";
    clear.textContent = "Clear list";
    clear.addEventListener("mousedown", (event) => event.preventDefault());
    clear.addEventListener("click", () => {
      storeRecentFiles([]);
      closeRecentMenu();
    });
    recentMenuEl.append(divider, clear);
  }
  recentMenuEl.hidden = false;
  recentButtonEl.setAttribute("aria-expanded", "true");
}

recentButtonEl.addEventListener("mousedown", (event) => event.preventDefault());
recentButtonEl.addEventListener("click", () => {
  if (recentMenuEl.hidden) openRecentMenu();
  else closeRecentMenu();
});

document.addEventListener("pointerdown", (event) => {
  if (!recentMenuEl.hidden && !event.target.closest(".recent")) closeRecentMenu();
});

window.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Escape" && !recentMenuEl.hidden) {
      closeRecentMenu();
      event.stopImmediatePropagation();
    }
  },
  true,
);

// ---------------------------------------------------------------------------
// Quitting with unsaved changes

async function quitAfterConfirming(event) {
  const unsaved = documents.filter(isDirty);
  if (unsaved.length === 0) return;
  event.preventDefault();

  document.querySelector("#quit-title").textContent = unsaved.length === 1
    ? `Save changes to ${unsaved[0].title}?`
    : `Save changes to ${unsaved.length} files?`;
  quitDialogEl.returnValue = "cancel";
  quitDialogEl.showModal();
  const choice = await new Promise((resolve) => {
    quitDialogEl.addEventListener("close", () => resolve(quitDialogEl.returnValue), { once: true });
  });

  if (choice === "save") {
    for (const file of unsaved) {
      activate(file.id);
      if (!await saveDocument(file)) return;
    }
  } else if (choice !== "discard") {
    return;
  }
  await getCurrentWindow().destroy();
}

if ("__TAURI_INTERNALS__" in window) {
  getCurrentWindow().onCloseRequested(quitAfterConfirming);
  getVersion().then((version) => {
    document.querySelector("#app-version").textContent = `v${version.split(".")[0]}`;
  });
  // Files passed on the command line (e.g. double-clicking a .txt file), both
  // at startup and when another launch is forwarded to this window.
  listen("open-files", (event) => openPaths(event.payload));
  invoke("startup_files").then((paths) => {
    if (paths.length > 0) openPaths(paths);
  });
}

// ---------------------------------------------------------------------------
// Wiring

document.querySelector("#new-file").addEventListener("click", createDocument);
document.querySelector("#add-tab").addEventListener("click", createDocument);
document.querySelector("#empty-new").addEventListener("click", createDocument);
document.querySelector("#open-files").addEventListener("click", openFiles);
document.querySelector("#empty-open").addEventListener("click", openFiles);
document.querySelector("#save-file").addEventListener("click", async () => {
  const current = activeDocument();
  if (current) await saveDocument(current);
});
document.querySelector("#find-button").addEventListener("click", () => openFindBar());
document.querySelector("#find-in-files-button").addEventListener("click", openFindInFiles);
document.querySelector("#sort-button").addEventListener("click", sortLines);
wrapButtonEl.addEventListener("click", toggleWordWrap);
document.querySelector("#print-button").addEventListener("click", printDocument);

// ---------------------------------------------------------------------------
// Printing

const printViewEl = document.querySelector("#print-view");
let titleBeforePrint = null;

function printDocument() {
  if (activeDocument()) window.print();
}

// Filled on beforeprint so every way of printing shows only the current file's text.
window.addEventListener("beforeprint", () => {
  const current = activeDocument();
  printViewEl.textContent = current ? current.editor.value : "";
  if (current) {
    titleBeforePrint = document.title;
    document.title = current.title;
  }
});
window.addEventListener("afterprint", () => {
  printViewEl.textContent = "";
  if (titleBeforePrint !== null) {
    document.title = titleBeforePrint;
    titleBeforePrint = null;
  }
});

document.addEventListener("keydown", async (event) => {
  if (document.querySelector("dialog[open]")) return;
  const key = event.key.toLowerCase();

  if (event.key === "Escape" && !findBarEl.hidden) {
    closeFindBar();
    return;
  }
  if (event.key === "F3") {
    event.preventDefault();
    findNext(event.shiftKey);
    return;
  }
  if (event.key === "F9" && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    sortLines();
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && key === "z") {
    event.preventDefault();
    toggleWordWrap();
    return;
  }
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

  if (event.shiftKey) {
    if (key === "f") {
      event.preventDefault();
      openFindInFiles();
    }
    return;
  }
  if (key === "n") {
    event.preventDefault();
    createDocument();
  } else if (key === "o") {
    event.preventDefault();
    await openFiles();
  } else if (key === "s") {
    event.preventDefault();
    const current = activeDocument();
    if (current) await saveDocument(current);
  } else if (key === "p") {
    event.preventDefault();
    printDocument();
  } else if (key === "w" && activeDocument()) {
    event.preventDefault();
    requestClose(activeDocumentId);
  } else if (key === "f" && activeDocument()) {
    event.preventDefault();
    openFindBar();
  } else if (key === "h" && activeDocument()) {
    event.preventDefault();
    openFindBar(true);
  } else if (key === "l" && document.activeElement === activeDocument()?.editor) {
    event.preventDefault();
    deleteCurrentLines();
  }
});

closeDialogEl.addEventListener("close", async () => {
  const choice = closeDialogEl.returnValue;
  const id = pendingCloseId;
  pendingCloseId = null;
  if (!id || choice === "cancel") return;
  if (choice === "discard") {
    closeDocument(id);
    return;
  }
  const file = documents.find((item) => item.id === id);
  if (file && await saveDocument(file)) closeDocument(id);
});

// Catches cursor moves the editor's own events miss, like holding an arrow key.
document.addEventListener("selectionchange", () => {
  if (document.activeElement === activeDocument()?.editor) scheduleEditorRefresh();
});
window.addEventListener("resize", () => {
  if (wordWrap) updateCurrentLine();
});

applyWordWrap();
render();
pruneRecentFiles();
