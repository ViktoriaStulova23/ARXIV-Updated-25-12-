import './styles.css';
import { parseResultMetadata, type Operation } from './result.js';
import { MAX_ARCHIVE_SIZE, MAX_ORIGINAL_SIZE, type Codec, type Method } from '../core/types.js';
import { translate, normalizeLanguage, normalizeTheme, formatSize, formatTime, formatRatio,
  formatSavings, serverError, type Language, type Theme, type CopyKey } from './i18n.js';

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element: ${id}`);
  return found as T;
}
const form = element<HTMLFormElement>('archive-form');
const controls = element<HTMLFieldSetElement>('controls');
const input = element<HTMLInputElement>('file-input');
const choose = element<HTMLButtonElement>('choose-file');
const remove = element<HTMLButtonElement>('remove-file');
const submit = element<HTMLButtonElement>('submit');
const dropzone = element('dropzone');
const status = element('request-status');
const error = element('error');
const result = element('result');
const download = element<HTMLAnchorElement>('download');
const closeResult = element<HTMLButtonElement>('close-result');
const tabs = [element<HTMLButtonElement>('compress-tab'), element<HTMLButtonElement>('decompress-tab')];
const methodInput = element<HTMLSelectElement>('method-input');

type ErrorInfo = { key: CopyKey; values?: Record<string, string | number> } |
  { httpStatus: number; code?: string; message?: string };
type ResultData = { operation: Operation; filename: string; originalSize: number; archiveSize: number; codec: Codec; elapsed: number; methodLabel?: CopyKey };
type StatusKey = 'loading' | 'processing' | 'done' | 'failed';
const methodNotes: Partial<Record<Method, CopyKey>> = {
  lz: 'lzNote', deflate: 'deflateNote', rans: 'ransNote', rans2: 'rans2Note', segmented: 'segmentedNote',
};
const manualMethodLabels: Partial<Record<Method, CopyKey>> = {
  rans: 'rans', rans2: 'rans2', segmented: 'segmented',
};
class UiFailure extends Error {
  constructor(public readonly info: ErrorInfo) { super('File processing failed'); }
}

function readPreference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* The preference still works for the current page. */ }
}

let language: Language = normalizeLanguage(readPreference('arxiv-language'));
let theme: Theme = normalizeTheme(readPreference('arxiv-theme'));
let operation: Operation = 'compress';
let file: File | null = null;
let busy = false;
let objectUrl: string | null = null;
let xhr: XMLHttpRequest | null = null;
let currentError: ErrorInfo | null = null;
let currentResult: ResultData | null = null;
let currentStatus: StatusKey | null = null;

const t = (key: CopyKey, values?: Record<string, string | number>) => translate(language, key, values);

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#101822' : '#edf3f9');
  for (const value of ['light', 'dark'] as const) {
    element(`theme-${value}`).setAttribute('aria-pressed', String(theme === value));
  }
}
function renderError() {
  error.hidden = currentError === null;
  error.textContent = currentError === null ? '' : 'key' in currentError ?
    t(currentError.key, currentError.values) :
    serverError(language, currentError.httpStatus, currentError.code, currentError.message);
}
function showError(info: ErrorInfo | null) {
  currentError = info;
  renderError();
}
function renderStatus() {
  status.textContent = currentStatus ? t(currentStatus) : '';
  status.classList.toggle('processing', currentStatus === 'loading' || currentStatus === 'processing');
}
function setStatus(value: StatusKey | null) {
  currentStatus = value;
  renderStatus();
}
function refreshFile() {
  element('drop-title').textContent = file?.name ?? t(operation === 'compress' ? 'drop' : 'dropArchive');
  element('drop-description').textContent = file ? formatSize(file.size, language) :
    t(operation === 'compress' ? 'pickDevice' : 'archiveFormat');
  choose.textContent = t(file ? 'replace' : 'choose');
  remove.hidden = !file;
  submit.disabled = !file || busy;
}
function renderOperation() {
  tabs.forEach((tab, index) => {
    const active = (index === 0 ? 'compress' : 'decompress') === operation;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  element('operation-panel').setAttribute('aria-labelledby', `${operation}-tab`);
  element('method-section').hidden = operation === 'decompress';
  element('decompress-note').hidden = operation === 'compress';
  element('drop-limit').textContent = t('limit', { n: operation === 'compress' ? 100 : 102 });
  element('submit-label').textContent = t(operation === 'compress' ? 'actionCompress' : 'actionDecompress');
  const method = methodInput.value as Method;
  element('method-note').textContent = t(methodNotes[method] ?? 'autoNote');
  refreshFile();
}

function stat(label: CopyKey, value: string, increase = false) {
  const group = document.createElement('div');
  const dt = document.createElement('dt'); dt.textContent = t(label);
  const dd = document.createElement('dd'); dd.textContent = value;
  if (increase) dd.classList.add('increase');
  group.append(dt, dd);
  return group;
}
function renderResult() {
  const data = currentResult;
  const stats = element('result-stats');
  const detail = element('result-detail');
  result.classList.toggle('has-result', data !== null);
  closeResult.hidden = !data;
  detail.hidden = !data;
  download.hidden = !data;
  const op = data?.operation ?? operation;
  element('result-title').textContent = t(data ? (op === 'compress' ? 'archiveReady' : 'originalReady') : 'result');
  element('result-name').textContent = data ? data.filename : t('waiting');
  element('integrity-text').textContent = t(data && op === 'decompress' ? 'verified' : 'integrity');
  element('download-label').textContent = t(op === 'compress' ? 'downloadArchive' : 'downloadOriginal');
  if (op === 'compress') {
    const increased = data !== null && data.archiveSize > data.originalSize;
    stats.replaceChildren(
      stat('originalSize', data ? formatSize(data.originalSize, language) : '—'),
      stat('archiveSize', data ? formatSize(data.archiveSize, language) : '—'),
      stat('ratio', data ? formatRatio(data.originalSize, data.archiveSize, language) : '—', increased),
      stat('time', data ? formatTime(data.elapsed, language) : '—'),
    );
    detail.textContent = data ?
      `${t('codec')}: ${data.methodLabel ? t(data.methodLabel) : data.codec} · ${t(increased ? 'increase' : 'saving')}: ${formatSavings(data.originalSize, data.archiveSize, language)}` : '';
  } else {
    stats.replaceChildren(
      stat('archiveSize', data ? formatSize(data.archiveSize, language) : '—'),
      stat('restoredSize', data ? formatSize(data.originalSize, language) : '—'),
      stat('codec', data ? data.codec : '—'),
      stat('time', data ? formatTime(data.elapsed, language) : '—'),
    );
    detail.textContent = '';
    detail.hidden = true;
  }
}
function clearResult() {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = null;
  download.removeAttribute('href');
  download.removeAttribute('download');
  currentResult = null;
  renderResult();
}
function applyLanguage() {
  document.documentElement.lang = language;
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('description'));
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach(node => {
    node.textContent = t(node.dataset.i18n as CopyKey);
  });
  for (const value of ['ru', 'en'] as const) {
    element(`language-${value}`).setAttribute('aria-pressed', String(language === value));
  }
  element('brand').setAttribute('aria-label', t('brand'));
  element('language-controls').setAttribute('aria-label', t('language'));
  element('theme-controls').setAttribute('aria-label', t('theme'));
  element('workbench').setAttribute('aria-label', t('workbench'));
  element('operation-tabs').setAttribute('aria-label', t('operation'));
  closeResult.setAttribute('aria-label', t('closeResult'));
  for (const value of ['light', 'dark'] as const) {
    const button = element(`theme-${value}`);
    button.setAttribute('aria-label', t(value));
    button.title = t(value);
  }
  renderOperation();
  renderResult();
  renderError();
  renderStatus();
}
for (const value of ['ru', 'en'] as const) {
  element(`language-${value}`).addEventListener('click', () => {
    language = value;
    writePreference('arxiv-language', language);
    applyLanguage();
  });
}
for (const value of ['light', 'dark'] as const) {
  element(`theme-${value}`).addEventListener('click', () => {
    theme = value;
    writePreference('arxiv-theme', theme);
    applyTheme();
  });
}

function selectFiles(files: FileList | File[]) {
  if (busy) return;
  clearResult();
  showError(null);
  setStatus(null);
  file = null;
  if (files.length !== 1) {
    showError({ key: 'oneFile' });
  } else {
    const candidate = files[0]!;
    const limit = operation === 'compress' ? MAX_ORIGINAL_SIZE : MAX_ARCHIVE_SIZE;
    if (candidate.size > limit) showError({ key: 'tooLarge', values: { n: operation === 'compress' ? 100 : 102 } });
    else file = candidate;
  }
  input.value = '';
  refreshFile();
}
function setOperation(next: Operation) {
  if (busy || next === operation) return;
  operation = next;
  file = null;
  input.value = '';
  input.accept = next === 'decompress' ? '.sarc' : '';
  clearResult();
  showError(null);
  setStatus(null);
  renderOperation();
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => setOperation(index === 0 ? 'compress' : 'decompress'));
  tab.addEventListener('keydown', event => {
    if (busy || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - index;
    setOperation(next === 0 ? 'compress' : 'decompress');
    tabs[next]!.focus();
  });
});
choose.addEventListener('click', () => input.click());
input.addEventListener('change', () => { if (input.files?.length) selectFiles(input.files); });
remove.addEventListener('click', () => {
  file = null; input.value = ''; clearResult(); showError(null); setStatus(null); refreshFile(); choose.focus();
});
let dragDepth = 0;
dropzone.addEventListener('dragenter', event => {
  event.preventDefault(); if (!busy) { dragDepth++; dropzone.classList.add('dragging'); }
});
dropzone.addEventListener('dragover', event => {
  event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
});
dropzone.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropzone.classList.remove('dragging');
});
dropzone.addEventListener('drop', event => {
  event.preventDefault(); dragDepth = 0; dropzone.classList.remove('dragging');
  if (!event.dataTransfer) return;
  const hasDirectory = Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory);
  selectFiles(hasDirectory ? [] : event.dataTransfer.files);
});
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => event.preventDefault());
methodInput.addEventListener('change', () => { clearResult(); showError(null); setStatus(null); renderOperation(); });

function showResult(response: XMLHttpRequest, original: File, elapsed: number) {
  const body = response.response as Blob;
  let metadata: ReturnType<typeof parseResultMetadata>;
  try {
    metadata = parseResultMetadata(name => response.getResponseHeader(name), operation, original.size, body.size);
  } catch (cause) {
    throw new UiFailure({ key: cause instanceof Error && cause.message.includes('SHA-256') ? 'invalidChecksum' : 'invalidMetadata' });
  }
  let filename = operation === 'compress' ? `${original.name}.sarc` : 'file.bin';
  const encodedName = response.getResponseHeader('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encodedName) {
    try { filename = decodeURIComponent(encodedName); }
    catch { throw new UiFailure({ key: 'invalidName' }); }
  }
  objectUrl = URL.createObjectURL(body);
  download.href = objectUrl;
  download.download = filename;
  const methodLabel = operation === 'compress' ? manualMethodLabels[methodInput.value as Method] : undefined;
  currentResult = { operation, filename, ...metadata, elapsed, ...(methodLabel ? { methodLabel } : {}) };
  renderResult();
  element('result-title').focus({ preventScroll: true });
  result.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'nearest' });
}
function send(data: FormData): Promise<XMLHttpRequest> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    xhr = request;
    request.open('POST', `/api/${operation}`);
    request.responseType = 'blob';
    request.timeout = 180_000;
    request.upload.onload = () => setStatus('processing');
    request.onload = () => resolve(request);
    request.onerror = () => reject(new UiFailure({ key: 'connection' }));
    request.ontimeout = () => reject(new UiFailure({ key: 'timeout' }));
    request.onabort = () => reject(new UiFailure({ key: 'aborted' }));
    request.send(data);
  });
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!file || busy) return;
  const original = file;
  clearResult(); showError(null);
  busy = true; controls.disabled = true; submit.disabled = true;
  tabs.forEach(tab => { tab.disabled = true; });
  form.setAttribute('aria-busy', 'true');
  setStatus('loading');
  const started = performance.now();
  try {
    const data = new FormData();
    data.append('file', original);
    if (operation === 'compress') data.append('method', methodInput.value);
    const response = await send(data);
    if (response.status < 200 || response.status >= 300) {
      let code: string | undefined;
      let message: string | undefined;
      try {
        const body: unknown = JSON.parse(await (response.response as Blob).text());
        if (body && typeof body === 'object' && 'error' in body && body.error && typeof body.error === 'object') {
          if ('code' in body.error && typeof body.error.code === 'string') code = body.error.code;
          if ('message' in body.error && typeof body.error.message === 'string') message = body.error.message;
        }
      } catch { /* A non-JSON proxy error still has a useful HTTP status. */ }
      throw new UiFailure({ httpStatus: response.status, code, message });
    }
    showResult(response, original, performance.now() - started);
  } catch (cause) {
    clearResult();
    showError(cause instanceof UiFailure ? cause.info : { key: 'generic' });
  } finally {
    xhr = null; busy = false; controls.disabled = false;
    tabs.forEach(tab => { tab.disabled = false; });
    form.setAttribute('aria-busy', 'false');
    refreshFile();
    setStatus(currentResult ? 'done' : currentError ? 'failed' : null);
  }
});
closeResult.addEventListener('click', () => { clearResult(); setStatus(null); refreshFile(); submit.focus(); });
window.addEventListener('pagehide', () => { xhr?.abort(); clearResult(); });
applyTheme();
applyLanguage();
