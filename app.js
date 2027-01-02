import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { unzipSync, strFromU8 } from 'fflate';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { load as parseYaml } from 'js-yaml';
import { fileMeta, basename, dirname, detectKind } from './src/format.js';
import { renderFileMeta } from './src/header.js';
import { TabStore } from './src/tabs.js';
import { renderTabBar } from './src/tabbar.js';
import { renderYamlValue, setAllOpen } from './src/yamlview.js';
import { detectDelimiter, parseCSV, renderCsvTable, columnCount } from './src/csvview.js';
import { applyTextDirection, addHeadingIds, findAnchorTarget } from './src/mdview.js';
import {
  classifyLink, resolveSegments, levelsAboveRoot, segmentsAfterRoot,
  relativeToDir, joinDiskPath, withBaseHref
} from './src/links.js';
import { findRootFor, saveRoot, ensureRead, fileAt, fileNamesIn } from './src/fsroots.js';
import { viewableNames, neighbour, arrowStep } from './src/siblings.js';
import { VERSION, RELEASE_DATE } from './src/version.js';
import { parse3MFParts } from './src/threemf.js';
import { computePeaks, formatTime } from './src/audioview.js';
import { modelFrame } from './src/framing.js';

const $ = (id) => document.getElementById(id);
const drop = $('drop'), mdWrap = $('mdWrap'), mdEl = $('md'), mdEdit = $('mdEdit'),
      mdEditToggle = $('mdEditToggle'), mdSaveBtn = $('mdSaveBtn'), mdDirty = $('mdDirty'),
      mdDirSel = $('mdDir'),
      newMdBtn = $('newMdBtn'), threeEl = $('three'),
      panel = $('panel'), info = $('info'), err = $('err'),
      kindBadge = $('kindBadge'), picker = $('picker'),
      fileInfo = $('fileInfo'), fileName = $('fileName'), filePath = $('filePath'),
      openFolderBtn = $('openFolderBtn'), tabbar = $('tabbar'),
      yamlEl = $('yaml'), yamlTree = $('yamlTree'),
      csvEl = $('csv'), csvTable = $('csvTable'), csvInfo = $('csvInfo'), csvHeaderToggle = $('csvHeaderToggle'),
      imageEl = $('image'), imgEl = $('imgEl'), imgInfo = $('imgInfo'),
      audioViewEl = $('audio'), audioEl = $('audioEl'), audioWave = $('audioWave'),
      audioFFT = $('audioFFT'), audioPlayBtn = $('audioPlay'), audioTimeEl = $('audioTime'),
      audioBackBtn = $('audioBack'), audioFwdBtn = $('audioFwd'),
      htmlViewEl = $('html'), htmlFrame = $('htmlFrame'), htmlOpenBtn = $('htmlOpenBtn'),
      htmlInfo = $('htmlInfo');

$('appVersion').textContent = `v${VERSION} · ${RELEASE_DATE}`;

// The folder of the file currently shown, for "Open folder".
let activeFolder = '';

// One tab per open document. Switching tabs re-renders from the cached payload.
const store = new TabStore();

let renderer, scene, camera, controls, currentMesh, gridHelper;

// On small work surfaces the same controls move into a disclosure.
const moreActions = $('moreActions'), fileActions = $('fileActions');
function setActionsOpen(open) {
  if (moreActions.getAttribute('aria-expanded') === String(open)) return;
  moreActions.setAttribute('aria-expanded', String(open));
  $('fileLocation').textContent = open && !fileInfo.hidden ? filePath.textContent || fileName.textContent : '';
}
moreActions.addEventListener('click', () => setActionsOpen(moreActions.getAttribute('aria-expanded') !== 'true'));
fileActions.addEventListener('click', e => {
  if (e.target.closest('button')) setActionsOpen(false);
});
function dismissActions(e) {
  if (!moreActions.contains(e.target) && !fileActions.contains(e.target)) setActionsOpen(false);
}
document.addEventListener('pointerdown', dismissActions);
document.addEventListener('focusin', dismissActions);
document.querySelector('.bar').addEventListener('keydown', e => {
  if (e.key === 'Escape' && moreActions.getAttribute('aria-expanded') === 'true') {
    setActionsOpen(false);
    moreActions.focus();
  }
});

// ---- view switching ----
function show(view) {
  setActionsOpen(false);
  // Landing (drop hero + prose) and the viewer area are siblings, never stacked.
  const isDrop = view === 'drop';
  document.body.dataset.view = view;
  placeLevel();
  $('landing').style.display = isDrop ? 'block' : 'none';
  document.querySelector('main').style.display = isDrop ? 'none' : 'flex';
  mdWrap.style.display  = view === 'md'    ? 'flex' : 'none';
  yamlEl.style.display  = view === 'yaml'  ? 'flex' : 'none';
  htmlViewEl.style.display = view === 'html' ? 'flex' : 'none';
  csvEl.style.display   = view === 'csv'   ? 'flex' : 'none';
  imageEl.style.display = view === 'image' ? 'flex' : 'none';
  audioViewEl.style.display = view === 'audio' ? 'flex' : 'none';
  threeEl.style.display = view === '3d'    ? 'block': 'none';
  panel.hidden          = view !== '3d';
  err.style.display     = view === 'err'   ? 'flex' : 'none';
  $('loading').style.display = view === 'loading' ? 'flex' : 'none';
  info.style.display    = view === '3d'    ? 'block': 'none';
}
function showError(msg, recovery = 'Check the file format and permissions, then reopen the file.') {
  $('reason').textContent = msg + '\n\n' + recovery;
  show('err');
}

// ---- YAML ----
function renderYamlDoc(text) {
  let value;
  try {
    value = parseYaml(text);
  } catch (e) {
    const line = e.mark ? ' at line ' + (e.mark.line + 1) + ', column ' + (e.mark.column + 1) : '';
    return showError('Invalid YAML' + line + '. ' + (e.reason || 'The document could not be parsed.'),
      'Check the indentation and punctuation, then reopen the file.');
  }
  renderYamlValue(yamlTree, value);
  show('yaml');
}
$('yExpand').addEventListener('click', () => setAllOpen(yamlTree, true));
$('yCollapse').addEventListener('click', () => setAllOpen(yamlTree, false));

// ---- CSV ----
let csvRows = []; // parsed rows of the currently active CSV tab

function renderCsvView() {
  renderCsvTable(csvTable, csvRows, { headerRow: csvHeaderToggle.checked });
  const cols = columnCount(csvRows);
  const dataRows = csvHeaderToggle.checked ? Math.max(csvRows.length - 1, 0) : csvRows.length;
  csvInfo.textContent = `${dataRows} rows × ${cols} cols`;
}
csvHeaderToggle.addEventListener('change', renderCsvView);

function renderCsvDoc(text) {
  csvRows = parseCSV(text, detectDelimiter(text));
  renderCsvView();
  show('csv');
}

// ---- header: file name / path + "open folder" ----
function setActiveFileMeta(meta) {
  activeFolder = renderFileMeta(
    { fileInfo, fileName, filePath, openFolderBtn }, meta);
}

// True when served by the local PowerShell helper (loopback origin), which can
// actually open Explorer for us via its /__open-folder endpoint.
const onHelper = ['127.0.0.1', 'localhost'].includes(location.hostname);

async function openContainingFolder() {
  // Best case: the Windows helper reveals the file in Explorer.
  if (onHelper) {
    try {
      // Name the shown file: links and ← / → move on from the one first opened.
      const shown = store.active?.link?.baseURL;
      const rel = isHelperFile(shown) ? new URL(shown).pathname.slice('/file'.length) : '';
      const res = await fetch('/__open-folder' + rel, { method: 'POST' });
      if (res.ok) { showToast('Revealed the file in Explorer.'); return; }
    } catch { /* fall through to clipboard */ }
  }
  // Otherwise we can only work with whatever path we were given.
  if (activeFolder) {
    try {
      await navigator.clipboard.writeText(activeFolder);
      showToast('Folder path copied to clipboard:\n' + activeFolder);
    } catch {
      showToast('Containing folder:\n' + activeFolder);
    }
    return;
  }
  showToast('Browsers hide local file paths from the file picker.\n'
    + 'Right-click the file → Open with → localViewer to enable Explorer integration.', 9000);
}
openFolderBtn.addEventListener('click', openContainingFolder);

// Bridge to the install toast defined in index.html (falls back to console).
function showToast(msg, ms) {
  if (typeof window.showToast === 'function') return window.showToast(msg, ms);
  console.log(msg);
}

// ---- Markdown: rendered preview + raw-source edit toggle ----
function renderMarkdown(text, dir) {
  marked.setOptions({ gfm: true, breaks: false });
  const html = DOMPurify.sanitize(marked.parse(text));
  mdEl.innerHTML = html;
  addHeadingIds(mdEl);
  applyTextDirection(mdEl, dir);
}

function renderMdTab(tab) {
  tab.dir = tab.dir || 'auto';
  mdSaveBtn.disabled = false;
  mdDirty.textContent = tab.dirty ? 'unsaved changes' : '';
  mdDirSel.value = tab.dir;
  if (tab.editing) {
    if (document.activeElement !== mdEdit) mdEdit.value = tab.payload.text;
    mdEdit.dir = tab.dir;
    mdEdit.style.display = 'block';
    mdEl.style.display = 'none';
    mdEditToggle.textContent = 'Preview';
  } else {
    mdEdit.style.display = 'none';
    mdEl.style.display = 'block';
    renderMarkdown(tab.payload.text, tab.dir);
    mdEditToggle.textContent = 'Edit';
  }
  show('md');
  // Opened through a link like other.md#setup: jump to that heading once.
  if (tab.pendingHash && !tab.editing) {
    const id = tab.pendingHash;
    tab.pendingHash = '';
    requestAnimationFrame(() => scrollToAnchor(id, false));
  }
}

mdDirSel.addEventListener('change', () => {
  const tab = store.active;
  if (!tab || tab.kind !== 'md') return;
  tab.dir = mdDirSel.value;
  renderMdTab(tab);
});

mdEditToggle.addEventListener('click', () => {
  const tab = store.active;
  if (!tab || tab.kind !== 'md') return;
  tab.editing = !tab.editing;
  renderMdTab(tab);
  if (tab.editing) mdEdit.focus();
});

mdEdit.addEventListener('input', () => {
  const tab = store.active;
  if (!tab || tab.kind !== 'md') return;
  tab.payload.text = mdEdit.value;
  tab.dirty = true;
  mdDirty.textContent = 'unsaved changes';
  renderTabBar(tabbar, store, tabBarHandlers);
});

mdEdit.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveActiveMd(); }
});

async function saveActiveMd() {
  const tab = store.active;
  if (!tab || tab.kind !== 'md') return;
  try {
    let handle = tab.payload.handle;
    if (!handle) {
      if (!window.showSaveFilePicker) return downloadMd(tab);
      handle = await window.showSaveFilePicker({
        suggestedName: tab.name || 'untitled.md',
        types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }]
      });
      tab.payload.handle = handle;
      tab.fileHandle = handle;
      tab.name = handle.name;
    }
    const writable = await handle.createWritable();
    await writable.write(tab.payload.text);
    await writable.close();
    tab.dirty = false;
    mdDirty.textContent = '';
    renderTabBar(tabbar, store, tabBarHandlers);
    showToast('Saved ' + tab.name);
  } catch (e) {
    if (e.name !== 'AbortError') showToast('Save failed: ' + (e.message || e) + '. Check write access or save a copy in another folder.');
  }
}
mdSaveBtn.addEventListener('click', saveActiveMd);

// Browsers without the File System Access API (no showSaveFilePicker) fall
// back to a plain download — the user re-saves it over the original by hand.
function downloadMd(tab) {
  const blob = new Blob([tab.payload.text], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = tab.name || 'untitled.md';
  a.click();
  URL.revokeObjectURL(url);
  tab.dirty = false;
  mdDirty.textContent = '';
  renderTabBar(tabbar, store, tabBarHandlers);
}

let untitledSeq = 0;
function newMdFile() {
  const name = 'untitled.md';
  const source = `untitled-${++untitledSeq}`;
  store.open({
    name, source, kind: 'md', meta: fileMeta(name, source),
    payload: { text: '', handle: null }, editing: true, untitled: true
  });
}
newMdBtn.addEventListener('click', newMdFile);

// ---- HTML: sandboxed preview (scripts run in an opaque origin) ----
function renderHtmlTab(tab) {
  const base = tab.link?.baseURL || '';
  htmlFrame.srcdoc = withBaseHref(tab.payload.text, base);
  htmlOpenBtn.hidden = !base;
  htmlInfo.textContent = base ? ''
    : 'Sandboxed preview — images and styles the page loads from its own folder are not shown.';
  show('html');
}
htmlOpenBtn.addEventListener('click', () => {
  const url = store.active?.link?.baseURL;
  if (url) window.open(url, '_blank', 'noopener');
});

// ---- Links inside rendered Markdown ----
// A plain <a href="other.md"> would navigate the whole app to
// <app-origin>/other.md (a 404 on GitHub Pages). Instead every click is routed:
//   #heading            → scroll inside the document
//   http(s) / mailto    → a new browser tab
//   other.md, ../a.md   → a new localViewer tab, read from the same folder
//   C:\x\a.md, file://  → the same, when it lies inside a granted folder
function onDocLinkClick(e) {
  if (e.type === 'auxclick' && e.button !== 1) return;
  const a = e.target.closest?.('a[href]');
  const tab = store.active;
  if (!a || !tab) return;
  e.preventDefault();
  followLink(tab, classifyLink(a.getAttribute('href')));
}
mdEl.addEventListener('click', onDocLinkClick);
mdEl.addEventListener('auxclick', onDocLinkClick);

function followLink(tab, link) {
  if (link.type === 'anchor') return scrollToAnchor(link.id, true);
  if (link.type === 'external') return window.open(link.url, '_blank', 'noopener,noreferrer');
  if (link.type !== 'relative' && link.type !== 'absolute') return;
  const opening = tab.link?.baseURL ? openLinkViaURL(tab, link) : openLinkViaFolder(tab, link);
  return Promise.resolve(opening).catch((e) => {
    console.error(e);
    showToast(`Couldn't open the link "${link.path}".\nReason: ${e.message || e.name || 'unknown'}.\n`
      + 'Check that the file exists, then try again.', 9000);
  });
}

function scrollToAnchor(id, reportMissing) {
  const el = findAnchorTarget(mdEl, id);
  if (el) el.scrollIntoView({ block: 'start' });
  else if (reportMissing) showToast(`No heading or anchor "#${id}" in this document.`);
}

// A link target that is already open: just switch to it (keeps unsaved edits).
function activateIfOpen(source, hash) {
  const open = store.tabs.find(t => t.source === source);
  if (!open) return false;
  if (store.activeId === open.id) { if (hash) scrollToAnchor(hash, true); return true; }
  if (hash) open.pendingHash = hash;
  store.activate(open.id);
  return true;
}

const SUPPORTED_HINT = 'localViewer shows .md, .html, .yaml, .csv, .stl, .3mf, .step, .scad, .gltf/.glb, images and audio.';

// --- documents that came from a URL (local helper, ?src=, remote) ---
function openLinkViaURL(tab, link) {
  const { baseURL, diskPath } = tab.link;
  let rel = link.path + (link.query || '');
  if (link.type === 'absolute') {
    const inside = diskPath ? relativeToDir(link.path, dirname(diskPath)) : null;
    if (inside == null) {
      return showToast(`Can't open ${link.path}\nIt is outside the folder of ${tab.name}, `
        + 'the only folder shared with this window. Use a relative link, or open that file directly.', 9000);
    }
    rel = inside;
  }
  const url = new URL(rel, baseURL);
  // The Windows helper only shares the opened file's folder, under /file/.
  if (new URL(baseURL).pathname.startsWith('/file/') && !url.pathname.startsWith('/file/')) {
    return showToast(`Can't open ${link.path}\nIt is above the folder of ${tab.name}, `
      + 'the only folder the local helper shares. Open that file directly instead.', 9000);
  }
  let name;
  try { name = basename(decodeURIComponent(url.pathname)); } catch { name = basename(url.pathname); }
  if (!detectKind(name)) return window.open(url.href, '_blank', 'noopener');
  const linkedDisk = diskPath ? joinDiskPath(dirname(diskPath), rel.split('?')[0]) : undefined;
  if (activateIfOpen(linkedDisk || url.href, link.hash)) return;
  return openFetchedLink(url.href, name, linkedDisk, link.hash);
}

async function openFetchedLink(url, name, diskPath, hash, replace) {
  const onLoopback = ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    return showToast(onLoopback
      ? `Couldn't open ${name}: the local helper isn't answering (it stops after 15 idle minutes).\n`
        + 'Open the file again from Explorer (Open with → localViewer).'
      : `Couldn't open ${name}: the request failed (${e.message || e}).\n`
        + 'The site may be offline or may not let other sites read it.', 9000);
  }
  if (!res.ok) {
    return showToast(`Couldn't open ${name}: ${res.status === 404 ? 'file not found' : 'HTTP ' + res.status}.\n`
      + `${diskPath || url}\nCheck the link path and the file name's spelling.`, 9000);
  }
  const blob = await res.blob();
  return loadFromBlob(name, blob, diskPath || url, undefined, { link: { baseURL: url, diskPath }, hash, replace });
}

// --- documents opened from disk (installed app, drop, Open file) ---
// The browser only hands us the one file, so reading its neighbours needs a
// folder grant. It is asked once per folder and remembered.
async function openLinkViaFolder(tab, link) {
  if (!window.showDirectoryPicker) {
    return showToast('Following links to other local files needs Edge or Chrome on a desktop '
      + '(File System Access API). Open the linked file directly instead.', 9000);
  }
  let ctx = tab.link?.root ? tab.link : null;
  if (!ctx && tab.fileHandle) ctx = await findRootFor(tab.fileHandle);
  let segs = ctx && targetSegments(ctx, link);
  if (!segs) {
    ctx = await askForFolder(tab, link, ctx);
    if (!ctx) return;
    segs = targetSegments(ctx, link);
    if (!segs) {
      return showToast(`"${ctx.root.name}" doesn't contain ${link.path}.\n`
        + 'Click the link again and choose a folder that contains both files.', 9000);
    }
  }
  if (!(await ensureRead(ctx.root))) {
    return showToast(`Read access to "${ctx.root.name}" wasn't granted, so the link can't be followed.\n`
      + 'Click the link again and choose Allow.', 9000);
  }
  if (ctx.dir && !tab.link?.root) rememberFolder(tab, ctx);

  const source = `${ctx.root.name}/${segs.join('/')}`;
  if (activateIfOpen(source, link.hash)) return;
  let fh;
  try {
    fh = await fileAt(ctx.root, segs);
  } catch (e) {
    if (e.name === 'NotFoundError') {
      return showToast(`Link target not found: ${source}\nCheck the link path and the file name's spelling.`, 9000);
    }
    if (e.name === 'TypeMismatchError') {
      return showToast(`${source} is a folder, not a file — localViewer opens files only.`, 9000);
    }
    throw e;
  }
  const file = await fh.getFile();
  if (!detectKind(file.name)) {
    return showToast(`${file.name} can't be shown here (unsupported file type).\n${SUPPORTED_HINT}`, 9000);
  }
  return loadFromBlob(file.name, file, source, fh,
    { link: { root: ctx.root, dir: segs.slice(0, -1) }, hash: link.hash });
}

function targetSegments(ctx, link) {
  if (link.type === 'absolute') return segmentsAfterRoot(link.path, ctx.root.name);
  return ctx.dir ? resolveSegments(ctx.dir, link.path) : null;
}

// The current tab now knows its folder: show the folder-relative path and use
// it as the tab identity, so a link back to this file re-uses this tab.
function rememberFolder(tab, ctx) {
  const source = `${ctx.root.name}/${[...ctx.dir, tab.name].join('/')}`;
  const meta = fileMeta(tab.name, source);
  store.update(tab.id, { link: { root: ctx.root, dir: ctx.dir }, source, meta });
  if (store.active === tab) setActiveFileMeta(meta);
}

async function askForFolder(tab, link, prev) {
  const grant = await pickFolder(tab, prev, link.type === 'absolute'
    ? `To open ${link.path}, choose a folder that contains it (asked once per folder).`
    : prev?.dir
      ? `This link goes ${levelsAboveRoot(prev.dir, link.path)} folder(s) above "${prev.root.name}".\n`
        + 'Choose a higher folder that contains both files.'
      : `To follow links in ${tab.name}, choose the folder that contains it (asked once per folder).`,
    'Link not opened');
  if (!grant) return null;
  if (!grant.dir && link.type !== 'absolute') {
    showToast(`"${grant.root.name}" doesn't contain ${tab.name}.\n`
      + 'Click the link again and choose the folder that holds this file (or one above it).', 9000);
    return null;
  }
  await saveRoot(grant.root);
  return grant;
}

// Ask for a folder and locate the current document in it. Returns
// { root, dir } — `dir` is null when the document isn't inside — or null when
// no folder was chosen (the user has been told).
async function pickFolder(tab, prev, message, cancelled) {
  showToast(message, 9000);
  const opts = { id: 'lv-links', mode: 'read' };
  if (tab.fileHandle || prev?.root) opts.startIn = tab.fileHandle || prev.root;
  let root;
  try {
    root = await window.showDirectoryPicker(opts);
  } catch (e) {
    showToast(e.name === 'AbortError'
      ? `${cancelled} — no folder was chosen.`
      : `Couldn't open the folder picker: ${e.message || e.name}.`);
    return null;
  }
  // Where does the current document sit inside the chosen folder?
  let dir = null;
  if (tab.fileHandle) {
    const segs = await root.resolve(tab.fileHandle).catch(() => null);
    if (segs) dir = segs.slice(0, -1);
  } else if (prev?.root) {
    const segs = await root.resolve(prev.root).catch(() => null);
    if (segs) dir = [...segs, ...prev.dir];
  } else {
    // Opened without a file handle: accept a folder that holds the file directly.
    const here = await root.getFileHandle(tab.name).catch(() => null);
    if (here) { dir = []; tab.fileHandle = here; }
  }
  return { root, dir };
}

// ---- ← / →: step through the other files in the same folder ----
const folderNav = $('folderNav'), folderPos = $('folderPos');

// A file served by the Windows helper, which can also list its folder.
function isHelperFile(url) {
  if (!url) return false;
  const { origin, pathname } = new URL(url);
  return onHelper && origin === location.origin && pathname.startsWith('/file/');
}

// New unsaved documents and files from other sites have no folder to browse.
function canBrowseFolder(tab) {
  if (!tab) return false;
  if (tab.link?.baseURL) return isHelperFile(tab.link.baseURL);
  return !tab.untitled || !!tab.fileHandle;
}

function renderFolderNav() {
  const tab = store.active;
  folderNav.hidden = !canBrowseFolder(tab);
  const at = tab?.position;
  folderPos.textContent = at ? `${at.index + 1} / ${at.total}` : '';
}

let stepping = false; // one step at a time, also while a folder prompt is open
async function stepInFolder(delta) {
  const tab = store.active;
  if (stepping || !canBrowseFolder(tab) || tab.loading) return;
  stepping = true;
  try {
    const folder = tab.link?.baseURL ? helperFolder(tab) : await grantedFolder(tab);
    if (!folder) return;
    const target = neighbour(viewableNames(await folder.list()), tab.name, delta);
    if (!target) {
      tab.position = null;
      renderFolderNav();
      return showToast(`${tab.name} is the only file in this folder that localViewer can show.\n`
        + 'Use Open file to choose a file from another folder.');
    }
    // Unsaved edits stay in their own tab; otherwise the tab is re-used.
    await folder.open(target.name, tab.dirty ? null : tab);
    if (store.active?.name === target.name) {
      store.active.position = target;
      renderFolderNav();
    }
  } catch (e) {
    console.error(e);
    showToast(`Couldn't move to the ${delta > 0 ? 'next' : 'previous'} file.\n${stepFailure(e)}`, 9000);
  } finally {
    stepping = false;
  }
}

function stepFailure(e) {
  if (e.name === 'NotFoundError') return 'The file or its folder was moved, renamed or deleted. Open the file again from its new location.';
  if (e.name === 'NotAllowedError') return 'The browser denied read access to the folder. Try again and choose Allow.';
  return `Reason: ${e.message || e.name || 'not known yet'}.\nUse Open file to choose the file directly.`;
}

function helperFolder(tab) {
  const { baseURL, diskPath } = tab.link;
  return {
    async list() {
      const dir = new URL('.', baseURL).pathname.slice('/file/'.length);
      const res = await fetch('/__list/' + dir).catch(() => {
        throw new Error("the local helper isn't answering (it stops after 15 idle minutes)");
      });
      if (!res.ok) throw new Error(`the local helper could not list the folder (HTTP ${res.status})`);
      return res.json();
    },
    open(name, replace) {
      const encoded = encodeURIComponent(name);
      const url = new URL('./' + encoded, baseURL).href;
      const disk = diskPath ? joinDiskPath(dirname(diskPath), encoded) : undefined;
      if (activateIfOpen(disk || url)) return;
      return openFetchedLink(url, name, disk, '', replace);
    }
  };
}

async function grantedFolder(tab) {
  if (!window.showDirectoryPicker) {
    showToast('Moving between files in a folder needs Edge or Chrome on a desktop '
      + '(File System Access API). Use Open file to choose several files at once instead.', 9000);
    return null;
  }
  let ctx = tab.link?.root ? tab.link : null;
  if (!ctx && tab.fileHandle) ctx = await findRootFor(tab.fileHandle);
  if (!ctx) {
    ctx = await pickFolder(tab, null,
      `To move between files, choose the folder that contains ${tab.name} (asked once per folder).`,
      'Still on the same file');
    if (!ctx) return null;
    if (!ctx.dir) {
      showToast(`"${ctx.root.name}" doesn't contain ${tab.name}.\n`
        + 'Press the arrow again and choose the folder that holds this file.', 9000);
      return null;
    }
    await saveRoot(ctx.root);
  }
  if (!(await ensureRead(ctx.root))) {
    showToast(`Read access to "${ctx.root.name}" wasn't granted, so its other files can't be shown.\n`
      + 'Press the arrow again and choose Allow.', 9000);
    return null;
  }
  const { root, dir } = ctx;
  if (!tab.link?.root) rememberFolder(tab, ctx);
  return {
    list: () => fileNamesIn(root, dir),
    async open(name, replace) {
      const source = [root.name, ...dir, name].join('/');
      if (activateIfOpen(source)) return;
      const handle = await fileAt(root, [...dir, name]);
      return loadFromBlob(name, await handle.getFile(), source, handle, { link: { root, dir }, replace });
    }
  };
}

$('prevFile').addEventListener('click', () => stepInFolder(-1));
$('nextFile').addEventListener('click', () => stepInFolder(1));
window.addEventListener('keydown', (e) => {
  const delta = document.querySelector('dialog[open]') ? 0 : arrowStep(e);
  if (!delta || !canBrowseFolder(store.active)) return;
  e.preventDefault();
  stepInFolder(delta);
});

// ---- Images (SVG + raster) ----
// A lightweight pan/zoom viewer: the <img> is transformed with scale+translate;
// wheel zooms toward the cursor, drag pans, and Fit/100% reset the view.
const imgView = { scale: 1, tx: 0, ty: 0, natW: 0, natH: 0 };

function applyImgTransform() {
  imgEl.style.transform =
    `translate(${imgView.tx}px, ${imgView.ty}px) scale(${imgView.scale})`;
}

function updateImgInfo() {
  const pct = Math.round(imgView.scale * 100);
  imgInfo.textContent = imgView.natW
    ? `${imgView.natW} × ${imgView.natH}px · ${pct}%`
    : `${pct}%`;
}

// Centre the image in the viewport at a given scale.
function centreImg(scale) {
  const r = imageEl.getBoundingClientRect();
  imgView.scale = scale;
  imgView.tx = (r.width  - imgView.natW * scale) / 2;
  imgView.ty = (r.height - imgView.natH * scale) / 2;
  applyImgTransform();
  updateImgInfo();
}

// Scale so the whole image fits, but never enlarge past 100%.
function fitImg() {
  const r = imageEl.getBoundingClientRect();
  if (!imgView.natW || !r.width) return;
  const s = Math.min(r.width / imgView.natW, r.height / imgView.natH, 1);
  centreImg(s);
}

// Zoom by `factor` keeping the point (cx,cy) — in viewport coords — fixed.
function zoomImgAt(factor, cx, cy) {
  const r = imageEl.getBoundingClientRect();
  const px = cx - r.left, py = cy - r.top;
  const next = Math.min(Math.max(imgView.scale * factor, 0.05), 40);
  const k = next / imgView.scale;
  imgView.tx = px - (px - imgView.tx) * k;
  imgView.ty = py - (py - imgView.ty) * k;
  imgView.scale = next;
  applyImgTransform();
  updateImgInfo();
}

function centreZoom(factor) {
  const r = imageEl.getBoundingClientRect();
  zoomImgAt(factor, r.left + r.width / 2, r.top + r.height / 2);
}

function renderImage(url) {
  imgView.scale = 1; imgView.tx = 0; imgView.ty = 0;
  imgEl.onload = () => {
    // SVGs may report 0 natural size when they lack intrinsic dimensions.
    imgView.natW = imgEl.naturalWidth  || imgEl.width  || 300;
    imgView.natH = imgEl.naturalHeight || imgEl.height || 300;
    fitImg();
  };
  imgEl.onerror = () => showError('Could not decode this image.', 'Check the image in another viewer or export a fresh PNG.');
  imgEl.alt = store.active?.name || 'Image preview';
  imgEl.src = url;
  show('image');
}

// --- image view controls (bound once) ---
$('imgZoomIn').addEventListener('click',  () => centreZoom(1.25));
$('imgZoomOut').addEventListener('click', () => centreZoom(1 / 1.25));
$('imgFit').addEventListener('click', fitImg);
$('imgActual').addEventListener('click', () => centreImg(1));
$('imgBg').addEventListener('change', (e) => {
  imageEl.classList.remove('bg-dark', 'bg-check', 'bg-light');
  imageEl.classList.add(e.target.value);
});
imageEl.classList.add('bg-dark');

imageEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  zoomImgAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
}, { passive: false });

let imgDrag = null;
imageEl.addEventListener('pointerdown', (e) => {
  imgDrag = { x: e.clientX, y: e.clientY, tx: imgView.tx, ty: imgView.ty };
  imageEl.setPointerCapture(e.pointerId);
  imageEl.classList.add('dragging');
});
imageEl.addEventListener('pointermove', (e) => {
  if (!imgDrag) return;
  imgView.tx = imgDrag.tx + (e.clientX - imgDrag.x);
  imgView.ty = imgDrag.ty + (e.clientY - imgDrag.y);
  applyImgTransform();
});
const endImgDrag = () => { imgDrag = null; imageEl.classList.remove('dragging'); };
imageEl.addEventListener('pointerup', endImgDrag);
imageEl.addEventListener('pointercancel', endImgDrag);

// ---- Audio: minimal player — space to play/pause, wheel to seek,
// waveform overview + a small live FFT of the current position ----
let audioCtx, analyser;
function ensureAudioGraph() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const source = audioCtx.createMediaElementSource(audioEl);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  analyser.connect(audioCtx.destination);
  requestAnimationFrame(audioLoop);
}

function sizeCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawWaveform(peaks, duration) {
  const { ctx, w, h } = sizeCanvas(audioWave);
  ctx.clearRect(0, 0, w, h);
  const mid = h / 2, n = peaks.mins.length, barW = Math.max(1, w / n);
  const playhead = duration ? audioEl.currentTime / duration : 0;
  const played = Math.ceil(n * playhead);
  ctx.fillStyle = '#FFD42A';
  for (let i = 0; i < n; i++) {
    if (i === played) ctx.fillStyle = '#B8C9D6';
    const y1 = mid - peaks.maxs[i] * mid, y2 = mid - peaks.mins[i] * mid;
    ctx.fillRect((i / n) * w, y1, barW, Math.max(1, y2 - y1));
  }
  if (duration) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect((audioEl.currentTime / duration) * w, 0, 1.5, h);
  }
}

function drawFFT() {
  const { ctx, w, h } = sizeCanvas(audioFFT);
  ctx.clearRect(0, 0, w, h);
  if (!analyser) return;
  const data = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(data);
  const barW = w / data.length;
  ctx.fillStyle = '#3DB389';
  for (let i = 0; i < data.length; i++) {
    const bh = (data[i] / 255) * h;
    ctx.fillRect(i * barW, h - bh, Math.max(1, barW - 1), bh);
  }
}

function updateAudioTime() {
  audioTimeEl.textContent = `${formatTime(audioEl.currentTime)} / ${formatTime(audioEl.duration)}`;
}

function audioLoop() {
  const tab = store.active;
  if (tab?.kind === 'audio') {
    if (tab.payload?.peaks) drawWaveform(tab.payload.peaks, tab.payload.duration);
    if (audioFFT.clientHeight) drawFFT();
    updateAudioTime();
  }
  requestAnimationFrame(audioLoop);
}

const missingWaves = new WeakSet();
function showWaveformState(tab) {
  const notice = $('audioNotice');
  notice.hidden = !!tab.payload.peaks;
  notice.textContent = tab.payload.peaks ? '' : !missingWaves.has(tab.payload)
    ? 'Reading waveform…'
    : 'The browser could not decode the waveform. Try playing the file or export it as WAV.';
  if (!notice.hidden) {
    audioWave.getContext('2d').clearRect(0, 0, audioWave.width, audioWave.height);
  }
}

async function decodeWaveform(tab) {
  const payload = tab.payload; // the tab may move on to another file meanwhile
  try {
    const audioBuffer = await audioCtx.decodeAudioData(payload.buffer.slice(0));
    payload.duration = audioBuffer.duration;
    const width = Math.max(audioWave.clientWidth, 300);
    payload.peaks = computePeaks(audioBuffer.getChannelData(0), width);
  } catch (e) {
    console.error(e);
    missingWaves.add(payload);
  } finally {
    if (store.active === tab && tab.payload === payload) showWaveformState(tab);
  }
}

function renderAudio(tab) {
  ensureAudioGraph();
  if (audioEl.src !== tab.payload.url) audioEl.src = tab.payload.url;
  if (!tab.payload.peaks && !tab.payload.decoding) {
    tab.payload.decoding = true;
    decodeWaveform(tab);
  }
  showWaveformState(tab);
  updateAudioTime();
  show('audio');
}

audioEl.addEventListener('error', () => {
  if (store.active?.kind !== 'audio' || audioEl.src !== store.active.payload?.url) return;
  const reason = audioEl.error?.code === 4 ? 'The browser does not support this audio source.'
    : audioEl.error?.code === 3 ? 'The browser could not decode the audio.' : 'Audio playback failed for an unknown reason.';
  showError(reason, 'Try a fresh copy or export the audio as WAV or MP3.');
});

audioPlayBtn.addEventListener('click', () => {
  audioCtx?.resume();
  if (audioEl.paused) audioEl.play(); else audioEl.pause();
});
audioEl.addEventListener('play',  () => { audioPlayBtn.textContent = '❚❚'; });
audioEl.addEventListener('pause', () => { audioPlayBtn.textContent = '▶'; });

audioBackBtn.addEventListener('click', () => { audioEl.currentTime = Math.max(audioEl.currentTime - 10, 0); });
audioFwdBtn.addEventListener('click', () => { audioEl.currentTime = Math.min(audioEl.currentTime + 10, audioEl.duration || Infinity); });

// Wheel over the waveform seeks; 2% of the track length per notch.
audioWave.addEventListener('wheel', (e) => {
  const tab = store.active;
  if (!tab?.payload?.duration) return;
  e.preventDefault();
  const step = tab.payload.duration * 0.02;
  audioEl.currentTime = Math.min(Math.max(audioEl.currentTime + (e.deltaY < 0 ? -step : step), 0), tab.payload.duration);
}, { passive: false });

// Space bar starts/stops playback, but only while an audio tab is active and
// focus isn't in a text field (so it doesn't hijack typing elsewhere).
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') return;
  if (store.active?.kind !== 'audio') return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
  e.preventDefault();
  audioCtx?.resume();
  if (audioEl.paused) audioEl.play(); else audioEl.pause();
});

// ---- three.js scene ----
function ensureThree() {
  if (renderer) return;
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x061E38);

  camera = new THREE.PerspectiveCamera(32, 1, 0.1, 5000);
  camera.position.set(120, 100, 140);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.domElement.setAttribute('aria-label', '3D model');
  threeEl.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = !matchMedia('(prefers-reduced-motion: reduce)').matches;

  // The key favours the front face. The cool light grazes the opposite
  // side, so the two visible walls don't receive identical illumination.
  scene.add(new THREE.HemisphereLight(0xffffff, 0x46607A, 1.05));
  const key = new THREE.DirectionalLight(0xffffff, 3.15);
  key.position.set(-3, 6, 4); scene.add(key);
  const rim = new THREE.DirectionalLight(0xB8C9D6, 1.65);
  rim.position.set(4, 1, -5); scene.add(rim);

  gridHelper = new THREE.GridHelper(400, 40, 0x46607A, 0x173B5C);
  gridHelper.material.transparent = true;
  gridHelper.material.opacity = 0.65;
  scene.add(gridHelper);

  const resize = () => {
    const r = threeEl.getBoundingClientRect();
    if (!r.width || !r.height) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(threeEl);
  resize();

  const loop = () => { controls.update(); renderer.render(scene, camera); requestAnimationFrame(loop); };
  loop();

  // panel controls
  $('colorPick').addEventListener('input', (e) => applyColor(e.target.value));
  $('wireToggle').addEventListener('change', (e) => applyWire(e.target.checked));
  $('gridToggle').addEventListener('change', (e) => { gridHelper.visible = e.target.checked; });
  $('fitBtn').addEventListener('click', fitView);
}

// Texture maps a material may hold (glTF materials can carry several).
const TEXTURE_SLOTS = [
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap',
  'aoMap', 'alphaMap', 'bumpMap', 'displacementMap', 'envMap', 'lightMap'
];

function clearModel() {
  if (!currentMesh) return;
  scene.remove(currentMesh);
  currentMesh.traverse?.((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach(m => {
        TEXTURE_SLOTS.forEach(slot => m[slot]?.dispose());
        m.dispose();
      });
    }
  });
  currentMesh = null;
}

function applyColor(hex) {
  if (!currentMesh) return;
  currentMesh.traverse?.((o) => {
    if (o.isMesh && o.material && 'color' in o.material) o.material.color.set(hex);
  });
}
function applyWire(on) {
  if (!currentMesh) return;
  currentMesh.traverse?.((o) => {
    if (o.isMesh && o.material) o.material.wireframe = on;
    if (o.isLineSegments && o.userData.viewerCreases) o.visible = !on;
  });
}

function fitView() {
  if (!currentMesh) return;
  const box = new THREE.Box3().setFromObject(currentMesh);
  // An empty box (e.g. a glTF scene with no mesh geometry — only lights/cameras)
  // leaves min/max at +/-Infinity, which would otherwise propagate as NaN.
  if (box.isEmpty()) { info.textContent = 'No visible geometry in this file. Export a scene with a mesh and reopen it.'; return; }
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  info.textContent =
    `size  ${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm\n` +
    `bbox  min(${box.min.x.toFixed(1)}, ${box.min.y.toFixed(1)}, ${box.min.z.toFixed(1)})`;

  // The first fit happens before ResizeObserver sees the unhidden canvas.
  const { width, height } = threeEl.getBoundingClientRect();
  if (width && height) camera.aspect = width / height;
  const { distance, direction } = modelFrame(size, camera.aspect, camera.fov);
  camera.position.set(...direction).multiplyScalar(distance).add(center);
  controls.target.copy(center);
  camera.near = distance / 2000;
  camera.far = distance * 100;
  camera.updateProjectionMatrix();
  controls.update();
  const gridSize = (Math.max(size.x, size.y, size.z) || 1) * 2;
  gridHelper.scale.set(gridSize / 400, 1, gridSize / 400);
  gridHelper.position.set(center.x, box.min.y, center.z);
}

function technicalMaterial() {
  return new THREE.MeshStandardMaterial({
    color: $('colorPick').value, metalness: 0, roughness: 0.58,
    wireframe: $('wireToggle').checked, side: THREE.DoubleSide
  });
}

// Creases distinguish hard edges without drawing every triangle. Skip
// the extra topology pass altogether for large parts and assemblies.
function showTechnicalModel(model) {
  const parts = [];
  let triangles = 0;
  model.traverse(part => {
    if (!part.isMesh) return;
    parts.push(part);
    triangles += (part.geometry.index || part.geometry.attributes.position).count / 3;
  });
  if (triangles <= 50000 && parts.length <= 128) {
    for (const part of parts) {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(part.geometry, 32),
        new THREE.LineBasicMaterial({ color: 0x0A2B4F }));
      edges.userData.viewerCreases = true;
      edges.visible = !part.material.wireframe;
      part.material.polygonOffset = true;
      part.material.polygonOffsetFactor = 1;
      part.material.polygonOffsetUnits = 1;
      part.add(edges);
    }
  }
  currentMesh = model;
  scene.add(model);
  show('3d');
  fitView();
}

// `data` is an ArrayBuffer (binary STL) or a string (ASCII STL, e.g. what the
// OpenSCAD compiler hands us). `zUp` rotates Z-up sources into the Y-up scene.
async function loadSTL(data, zUp = false) {
  ensureThree();
  clearModel();
  showGeometry(new STLLoader().parse(data), zUp);
}

// Center a geometry, sit it on the grid and display it. `zUp` rotates Z-up
// sources (3MF, OpenSCAD) into the Y-up scene.
function showGeometry(geom, zUp = false) {
  if (zUp) geom.rotateX(-Math.PI / 2);
  geom.computeVertexNormals();
  // center XZ, sit on Y=min
  geom.center();
  const box = new THREE.Box3().setFromBufferAttribute(geom.attributes.position);
  geom.translate(0, -box.min.y, 0);
  showTechnicalModel(new THREE.Mesh(geom, technicalMaterial()));
}

// three's ThreeMFLoader can't follow the production extension's cross-part
// `p:path` references, which is how every slicer saves multi-object/multi-plate
// projects — see src/threemf.js.
async function load3MF(buffer) {
  ensureThree();
  clearModel();
  try {
    const zip = unzipSync(new Uint8Array(buffer), { filter: (f) => /\.model$/i.test(f.name) });
    const parts = {};
    for (const [name, bytes] of Object.entries(zip)) parts[name] = strFromU8(bytes);
    const positions = parse3MFParts(parts);
    if (!positions.length) return showError('No mesh geometry found in this 3MF file.');
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    showGeometry(geom, true); // 3MF is Z-up
  } catch (e) {
    console.error(e);
    showError('Failed to load 3MF file.\n\n' + (e.message || e));
  }
}

// ---- STEP (via occt-import-js: WASM OpenCascade, tessellates B-rep to meshes) ----
// Loaded as a classic script in index.html, which defines the global factory
// `occtimportjs`. Instantiating the WASM module is expensive, so it's done
// once, lazily, on first use rather than at page load.
let occtPromise = null;
function ensureOcct() {
  if (!occtPromise) {
    if (typeof window.occtimportjs !== 'function') {
      return Promise.reject(new Error('STEP importer failed to load (occt-import-js script missing).'));
    }
    occtPromise = window.occtimportjs();
  }
  return occtPromise;
}

async function loadSTEP(buffer) {
  ensureThree();
  clearModel();
  const isCurrent = renderGuard();
  try {
    const occt = await ensureOcct();
    if (!isCurrent()) return;
    const result = occt.ReadStepFile(new Uint8Array(buffer), null);
    if (!result.success || !result.meshes.length) {
      return showError('Could not parse this STEP file (unsupported or corrupt).');
    }
    const group = new THREE.Group();
    for (const mesh of result.meshes) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3));
      if (mesh.attributes.normal) {
        geom.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3));
      } else {
        geom.computeVertexNormals();
      }
      geom.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.index.array), 1));
      group.add(new THREE.Mesh(geom, technicalMaterial()));
    }
    // STEP (like 3MF) is Z-up by convention in CAD tools; convert to Y-up.
    group.rotation.x = -Math.PI / 2;
    showTechnicalModel(group);
  } catch (e) {
    console.error(e);
    if (isCurrent()) showError('Failed to load STEP file.\n\n' + (e.message || e));
  }
}

// ---- glTF / GLB ----
// GLTFLoader.parse() handles both binary GLB and JSON glTF ArrayBuffers.
// Unlike STL/3MF/STEP (Z-up, single untextured mesh we recolor), glTF is
// already Y-up and carries its own materials/textures, so we show the scene
// as authored rather than forcing a uniform color.
async function loadGLTF(buffer) {
  ensureThree();
  clearModel();
  const isCurrent = renderGuard();
  try {
    const gltf = await new Promise((resolve, reject) => {
      new GLTFLoader().parse(buffer, '', resolve, reject);
    });
    if (!isCurrent()) return;
    if (!gltf.scene) return showError('This glTF/GLB file has no default scene to display.');
    currentMesh = gltf.scene;
    scene.add(currentMesh);
    show('3d'); fitView();
  } catch (e) {
    console.error(e);
    if (isCurrent()) showError('Failed to load glTF/GLB file.\n\n'
      + 'Note: a .gltf file referencing external .bin/texture files can\'t be resolved from a single dropped file — use the self-contained .glb form instead.\n\n'
      + (e.message || e));
  }
}

// ---- OpenSCAD (.scad, compiled in the browser by openscad-wasm) ----
// The engine is ~14 MB, so it's imported lazily on first use — same deal as the
// STEP importer above. It compiles the source to ASCII STL, which the STL path
// already knows how to draw.
// ponytail: no include<>/use<> resolution — the WASM filesystem only holds the
// one file we write. Mount the sibling files if multi-file projects show up.
let scadPromise = null;
let scadLog = [];
function ensureScad() {
  if (!scadPromise) {
    scadPromise = import('openscad-wasm')
      .then(m => m.createOpenSCAD({ printErr: (t) => scadLog.push(t) }));
  }
  return scadPromise;
}

async function loadSCAD(text) {
  $('loadingText').textContent = 'Compiling OpenSCAD… the first run downloads the ~14 MB engine.';
  show('loading');
  const isCurrent = renderGuard();
  try {
    const scad = await ensureScad();
    if (!isCurrent()) return;
    scadLog = [];
    const stl = await scad.renderToStl(text);
    if (!isCurrent()) return;
    await loadSTL(stl, true); // OpenSCAD is Z-up
  } catch (e) {
    console.error(e);
    if (isCurrent()) showError('OpenSCAD could not compile this file.',
      'Check the source in OpenSCAD and include any dependencies in the same file. The first run also needs a connection.');
  }
}

function modelError(tab) {
  if (store.active !== tab) return;
  showError('The ' + tab.kind.toUpperCase() + ' preview could not be created. The cause is unknown.',
    'Check that WebGL is available and the file opens in a model editor, then try again.');
}

// ---- tabs: render the active document, redraw the tab strip ----
// Slow loaders finish after the user may have moved on; the guard tells them
// whether theirs is still the document on screen.
let renderSeq = 0;
function renderGuard() {
  const seq = renderSeq;
  return () => seq === renderSeq;
}

function renderActive() {
  renderSeq++;
  const tab = store.active;
  renderFolderNav();
  if (!tab) {
    kindBadge.textContent = 'no file';
    setActiveFileMeta(null);
    show('drop');
    return;
  }
  kindBadge.textContent = tab.kind.toUpperCase();
  setActiveFileMeta(tab.meta);
  if (tab.loading) {
    $('loadingText').textContent = `Loading ${tab.name}…`;
    show('loading');
    return;
  }
  if (tab.kind === 'md') renderMdTab(tab);
  else if (tab.kind === 'html') renderHtmlTab(tab);
  else if (tab.kind === 'yaml') renderYamlDoc(tab.payload.text);
  else if (tab.kind === 'csv') renderCsvDoc(tab.payload.text);
  else if (tab.kind === 'image') renderImage(tab.payload.url);
  else if (tab.kind === 'audio') renderAudio(tab);
  else if (tab.kind === 'stl') loadSTL(tab.payload.buffer).catch(() => modelError(tab));
  else if (tab.kind === '3mf') load3MF(tab.payload.buffer).catch(() => modelError(tab));
  else if (tab.kind === 'step') loadSTEP(tab.payload.buffer).catch(() => modelError(tab));
  else if (tab.kind === 'gltf') loadGLTF(tab.payload.buffer).catch(() => modelError(tab));
  else if (tab.kind === 'scad') loadSCAD(tab.payload.text);
}

// Free the blob URL backing a media tab so closing/refreshing it doesn't leak,
// and stop the sound of an audio file that is going away.
function revokeTabURL(id) {
  const tab = store.tabs.find(t => t.id === id);
  if (tab?.kind === 'audio' && tab.payload && audioEl.src === tab.payload.url) audioEl.pause();
  if ((tab?.kind === 'image' || tab?.kind === 'audio') && tab.payload?.url) URL.revokeObjectURL(tab.payload.url);
}

const tabBarHandlers = {
  onActivate: (id) => store.activate(id),
  onClose: (id) => {
    const tab = store.tabs.find(t => t.id === id);
    if (tab?.dirty && !confirm(`Discard unsaved changes to "${tab.name}"?`)) return;
    revokeTabURL(id);
    store.close(id);
  }
};

// Re-render the viewer only when the active document (or its payload / loading
// state) actually changed, so a background tab finishing its load never
// disturbs the tab the user is working in.
let renderedTab = null, renderedPayload = null, renderedLoading = false;
store.subscribe(() => {
  renderTabBar(tabbar, store, tabBarHandlers);
  const tab = store.active;
  if (tab && tab === renderedTab && tab.payload === renderedPayload
      && !!tab.loading === renderedLoading) return;
  renderedTab = tab;
  renderedPayload = tab ? tab.payload : null;
  renderedLoading = !!tab?.loading;
  renderActive();
});

// ---- entrypoint ----
// `source` is the most informative locator we have (full URL, ?path=, or just
// the file name) and drives the header path display + "Open folder".
// `handle` is the file's FileSystemFileHandle when the browser gave us one;
// `link` is where the file came from (URL, or granted folder + path) so links
// inside it can be followed; `hash` is a heading to scroll to once shown;
// `replace` is an open tab that should show this file instead of its own.
async function loadFromBlob(name, blob, source, handle, { link = null, hash = '', replace = null } = {}) {
  const meta = fileMeta(name, source);
  if (!meta.kind) {
    kindBadge.textContent = 'unknown';
    return showError(`Unsupported file: ${name}`, 'Choose a supported file or export a copy in one of these formats. ' + SUPPORTED_HINT);
  }
  if (replace) {
    // Read first, then swap: no loading flash, and a failure keeps the old file.
    const payload = await readPayload(meta.kind, blob, handle);
    if (!store.tabs.includes(replace)) { // closed while reading
      if (payload.url) URL.revokeObjectURL(payload.url);
      return;
    }
    const loaded = {
      name, source: meta.source, kind: meta.kind, meta, payload, loading: false, dirty: false,
      editing: false, untitled: false, dir: 'auto', fileHandle: handle || null, link,
      pendingHash: hash, position: null
    };
    // The user could edit the original while the folder or blob was being read.
    // Recheck before replacing it, and never refresh a separately opened target.
    if (replace.dirty) {
      if (store.active !== replace || activateIfOpen(meta.source, hash)) {
        if (payload.url) URL.revokeObjectURL(payload.url);
        return;
      }
      store.open(loaded);
    } else {
      revokeTabURL(replace.id);
      store.update(replace.id, loaded);
    }
    for (const el of [mdEl, yamlTree, csvTable]) el.scrollTo(0, 0);
    return;
  }
  // Prior tab for the same source: free its object URL before replacing it.
  const prior = store.tabs.find(t => t.source === meta.source);
  if (prior) revokeTabURL(prior.id);
  // Show the tab (with a spinner) right away; the payload is read afterwards so
  // the other tabs stay usable while this file is being processed.
  const tab = store.open({
    name, source: meta.source, kind: meta.kind, meta, payload: null, loading: true, dirty: false,
    fileHandle: handle || null, link, pendingHash: hash
  });
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    const payload = await readPayload(meta.kind, blob, handle);
    if (!store.tabs.includes(tab)) { // closed while loading
      if (payload.url) URL.revokeObjectURL(payload.url);
      return;
    }
    store.update(tab.id, { payload, loading: false });
  } catch (e) {
    console.error(e);
    store.close(tab.id);
    showError(`Failed to load ${name}

${e.message || e}`);
  }
}

async function readPayload(kind, blob, handle) {
  let payload;
  if (['md', 'html', 'yaml', 'csv', 'scad'].includes(kind)) payload = { text: await blob.text() };
  else if (kind === 'image') payload = { url: URL.createObjectURL(blob) };
  else {
    const buffer = await blob.arrayBuffer();
    payload = kind === 'audio' ? { url: URL.createObjectURL(blob), buffer } : { buffer };
  }
  // A FileSystemFileHandle (only available when launched via the OS file
  // handler) lets the md editor write straight back to disk on Save.
  if (handle && kind === 'md') payload.handle = handle;
  return payload;
}

// `sourceOverride` is the real on-disk path when the Windows helper passes
// ?path=; it drives the header path display and "Open folder".
async function loadFromURL(url, sourceOverride) {
  const name = (sourceOverride ? basename(sourceOverride) : url.split(/[?#]/)[0].split('/').pop())
    || 'remote';
  const res = await fetch(url);
  if (!res.ok) return showError(`Fetch failed: HTTP ${res.status}.`, 'Check the address and access permissions, then try again.');
  const blob = await res.blob();
  // Absolute URL as the identity, so a link back to this file re-uses its tab.
  const absURL = new URL(url, location.href).href;
  const link = { baseURL: absURL, diskPath: sourceOverride };
  return loadFromBlob(name, blob, sourceOverride || absURL, undefined, { link });
}

function loadFiles(files) {
  for (const f of files) loadFromBlob(f.name, f);
}

// ---- input handlers ----
picker.addEventListener('change', (e) => {
  if (e.target.files?.length) loadFiles(e.target.files);
  e.target.value = ''; // allow re-opening the same file
});

// Only the paper rotates. The horizontal cut marks a state, never an estimated percentage.
const level = $('level');
const drawing = $('drawing');
const dragSurface = $('dragSurface');
let dragDepth = 0;

function placeLevel() {
  const host = document.body.classList.contains('dragging-file')
    ? dragSurface : document.body.dataset.view === 'loading' ? $('loading') : drawing;
  if (level.parentNode !== host) host.prepend(level);
}

function showDropTarget(e) {
  e.preventDefault();
  if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
  if (e.type === 'dragenter') dragDepth++;
  const tilt = Math.max(-16, Math.min(16, 32 * (e.clientX / window.innerWidth - 0.5)));
  dragSurface.style.setProperty('--angle', tilt + 'deg');
  if (drop.classList.contains('over')) return;
  const count = Array.from(e.dataTransfer.items || []).filter(item => item.kind === 'file').length;
  $('releaseText').textContent = count > 1 ? 'Release to open ' + count + ' files' : 'Release to open';
  drop.classList.add('over');
  document.body.classList.add('dragging-file');
  placeLevel();
}

function clearDropTarget(e) {
  e.preventDefault();
  if (e.type === 'dragleave' && --dragDepth > 0) return;
  dragDepth = 0;
  drop.classList.remove('over');
  document.body.classList.remove('dragging-file');
  placeLevel();
}

window.addEventListener('dragenter', showDropTarget);
window.addEventListener('dragover', showDropTarget);
window.addEventListener('dragleave', clearDropTarget);
window.addEventListener('drop', clearDropTarget);
window.addEventListener('dragend', clearDropTarget);
// Chromium also hands out a file handle per dropped file; keeping it lets
// links inside the file be followed and Save write back to the original.
window.addEventListener('drop', (e) => {
  const dt = e.dataTransfer;
  if (!dt?.files?.length) return;
  const files = [...dt.files];
  const items = [...dt.items].filter(i => i.kind === 'file');
  if (items.length !== files.length || typeof items[0]?.getAsFileSystemHandle !== 'function') {
    return loadFiles(files);
  }
  // getAsFileSystemHandle must be called synchronously, inside the event.
  const pending = items.map(i => i.getAsFileSystemHandle().catch(() => null));
  Promise.all(pending).then((handles) => files.forEach((f, i) =>
    loadFromBlob(f.name, f, undefined, handles[i]?.kind === 'file' ? handles[i] : undefined)));
});

// "Open file": prefer the File System Access picker, which returns handles.
const pickerLabel = document.querySelector('label[for="picker"]');
for (const id of ['chooseFile', 'retry']) {
  $(id).addEventListener('click', () => pickerLabel.click());
}
pickerLabel.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  pickerLabel.click();
});
if (window.showOpenFilePicker && pickerLabel) {
  pickerLabel.addEventListener('click', async (e) => {
    e.preventDefault();
    let handles;
    try {
      handles = await window.showOpenFilePicker({ multiple: true, id: 'lv-open' });
    } catch (err) {
      if (err.name !== 'AbortError') showToast(`Couldn't open the file picker: ${err.message || err.name}. Try dropping a file here.`);
      return;
    }
    for (const h of handles) {
      try {
        const f = await h.getFile();
        loadFromBlob(f.name, f, undefined, h);
      } catch (err) {
        showToast(`Couldn't read ${h.name}: ${err.message || err.name}. Check read access and try again.`);
      }
    }
  });
}

// ---- File Handling API: launched from the OS (installed PWA) ----
// When localViewer is installed, Edge/Chrome register it as a handler for
// .md/.stl/.3mf. Opening such a file from Explorer launches the app and
// delivers the file here — no local server, no PowerShell.
if ('launchQueue' in window && 'LaunchParams' in window) {
  launchQueue.setConsumer(async (launchParams) => {
    if (!launchParams.files || !launchParams.files.length) return;
    try {
      for (const handle of launchParams.files) {
        const file = await handle.getFile();
        await loadFromBlob(file.name, file, undefined, handle);
      }
    } catch (e) {
      console.error(e);
      showError('Failed to open the launched file.\n\n' + (e.message || e));
    }
  });
}

// ---- auto-load via ?src= (used by the local PowerShell helper) ----
// ?path= carries the real on-disk path so the header can show it and the
// "Open folder" button can reveal the file in Explorer.
const params = new URLSearchParams(location.search);
const src = params.get('src');
const path = params.get('path');
if (src) {
  $('loadingText').textContent = 'Opening URL…';
  show('loading');
  loadFromURL(src, path || undefined).catch(() =>
    showError('The browser could not load this URL.', 'Check your connection and the address, or open a local copy.'));
}
