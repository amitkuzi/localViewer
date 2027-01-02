import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The browser resolves these imports from a CDN. Exercise the real app,
// editor, folder navigation and TabStore without network or WebGL.
vi.mock('three', () => ({}));
vi.mock('three/addons/controls/OrbitControls.js', () => ({}));
vi.mock('three/addons/loaders/STLLoader.js', () => ({}));
vi.mock('three/addons/loaders/GLTFLoader.js', () => ({}));
vi.mock('fflate', () => ({}));
vi.mock('js-yaml', () => ({}));
vi.mock('marked', () => ({ marked: { setOptions() {}, parse: text => text } }));
vi.mock('dompurify', () => ({ default: { sanitize: html => html } }));

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const el = id => document.getElementById(id);
const labels = () => Array.from(document.querySelectorAll('.tab-label'), t => t.textContent);
let next;

beforeEach(async () => {
  vi.resetModules();
  const { window } = new JSDOM(html, { url: 'http://localhost/?src=/file/a.md' });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('location', window.location);
  vi.stubGlobal('requestAnimationFrame', queueMicrotask);
  window.HTMLElement.prototype.scrollTo = vi.fn();
  window.showToast = vi.fn();

  next = { text: vi.fn(async () => 'second') };
  vi.stubGlobal('fetch', async url => {
    if (url === '/__list/') return { ok: true, json: async () => ['a.md', 'b.md'] };
    if (url === '/file/a.md') return { ok: true, blob: async () => new Blob(['first']) };
    if (url === 'http://localhost/file/b.md') return { ok: true, blob: async () => next };
    throw new Error('Unexpected fetch ' + url);
  });
  await import('../app.js');
  await vi.waitFor(() => expect(el('md').textContent).toBe('first'));
});

afterEach(() => {
  window.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function edit() {
  el('mdEditToggle').click();
  el('mdEdit').value = 'first + unsaved';
  el('mdEdit').dispatchEvent(new window.Event('input', { bubbles: true }));
  expect(labels()).toEqual(['a.md •']);
}

async function startStep() {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  next.text.mockReturnValueOnce(pending);
  el('nextFile').click();
  await vi.waitFor(() => expect(next.text).toHaveBeenCalledOnce());
  return finish;
}

it('preserves an edit made while the next file is being read', async () => {
  const id = document.querySelector('.tab').dataset.id;
  const finish = await startStep();
  edit();
  finish('second');
  await vi.waitFor(() => expect(el('folderPos').textContent).toBe('2 / 2'));
  expect(labels()).toEqual(['a.md •', 'b.md']);
  expect(el('md').textContent).toBe('second');
  expect(el('mdDirty').textContent).toBe('');
  expect(next.text).toHaveBeenCalledOnce();

  el('prevFile').click();
  await vi.waitFor(() => expect(el('folderPos').textContent).toBe('1 / 2'));
  expect(document.querySelector('.tab.active').dataset.id).toBe(id);
  expect(el('mdDirty').textContent).toBe('unsaved changes');
  expect(el('mdEdit').value).toBe('first + unsaved');
  el('mdEditToggle').click();
  expect(el('md').textContent).toBe('first + unsaved');
});

it('still reuses a clean tab after a delayed read', async () => {
  const id = document.querySelector('.tab').dataset.id;
  const finish = await startStep();
  finish('second');
  await vi.waitFor(() => expect(el('folderPos').textContent).toBe('2 / 2'));
  expect(labels()).toEqual(['b.md']);
  expect(document.querySelector('.tab.active').dataset.id).toBe(id);
  expect(el('md').textContent).toBe('second');
});

it('keeps edits that already existed when navigation started', async () => {
  edit();
  const finish = await startStep();
  finish('second');
  await vi.waitFor(() => expect(el('folderPos').textContent).toBe('2 / 2'));
  expect(labels()).toEqual(['a.md •', 'b.md']);
});

it('does not resurrect a tab closed during the read', async () => {
  const finish = await startStep();
  document.querySelector('.tab-close').click();
  finish('second');
  await new Promise(setImmediate); // drain the read continuation
  expect(labels()).toEqual([]);
  expect(document.body.dataset.view).toBe('drop');
});

it('keeps late edits on a read failure and allows a retry', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const finish = await startStep();
  edit();
  finish(Promise.reject(new Error('read failed')));
  await vi.waitFor(() => expect(window.showToast).toHaveBeenCalledOnce());
  expect(labels()).toEqual(['a.md •']);
  expect(el('mdEdit').value).toBe('first + unsaved');
  el('nextFile').click();
  await vi.waitFor(() => expect(el('folderPos').textContent).toBe('2 / 2'));
  expect(labels()).toEqual(['a.md •', 'b.md']);
});

it('does not take focus from a new document after an edit', async () => {
  const finish = await startStep();
  edit();
  el('newMdBtn').click();
  finish('second');
  await new Promise(setImmediate);
  expect(el('fileName').textContent).toBe('untitled.md');
  expect(labels()).toEqual(['a.md •', 'untitled.md']);
});

it('keeps both edits if the destination was opened separately during the read', async () => {
  const finish = await startStep();
  edit();
  el('mdEditToggle').click();
  el('md').innerHTML = '<a href="b.md">open next</a>';
  el('md').firstChild.click();
  await vi.waitFor(() => expect(el('md').textContent).toBe('second'));
  el('mdEditToggle').click();
  el('mdEdit').value = 'second + unsaved';
  el('mdEdit').dispatchEvent(new window.Event('input', { bubbles: true }));
  expect(labels()).toEqual(['a.md •', 'b.md •']);
  document.querySelector('.tab').click();
  finish('stale');
  await vi.waitFor(() => expect(el('folderPos').textContent).toBe('2 / 2'));
  expect(labels()).toEqual(['a.md •', 'b.md •']);
  expect(el('mdEdit').value).toBe('second + unsaved');
  el('mdEditToggle').click();
  expect(el('md').textContent).toBe('second + unsaved');
});
