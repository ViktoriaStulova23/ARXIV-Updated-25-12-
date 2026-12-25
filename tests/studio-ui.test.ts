import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildServer } from '../server/app.js';
import { multipartBody } from './helpers.js';

type FakeEvent = { preventDefault(): void };
type Handler = (event: FakeEvent) => unknown;
class FakeNode {
  textContent = '';
  title = '';
  value = '';
  accept = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  href = '';
  download = '';
  files: File[] = [];
  dataset: Record<string, string> = {};
  children: FakeNode[] = [];
  attributes = new Map<string, string>();
  handlers = new Map<string, Handler>();
  classes = new Set<string>();
  classList = {
    add: (value: string) => this.classes.add(value),
    remove: (value: string) => this.classes.delete(value),
    toggle: (value: string, force: boolean) => force ? this.classes.add(value) : this.classes.delete(value),
  };
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) {
    this.attributes.delete(name);
    if (name === 'href') this.href = '';
    if (name === 'download') this.download = '';
  }
  addEventListener(name: string, handler: Handler) { this.handlers.set(name, handler); }
  append(...children: FakeNode[]) { this.children.push(...children); }
  replaceChildren(...children: FakeNode[]) { this.children = children; }
  focus() {}
  scrollIntoView() {}
  click() { return this.trigger('click'); }
  trigger(name: string) { return this.handlers.get(name)?.({ preventDefault() {} }); }
}

describe('Studio client with real compression API and simulated DOM', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('switches themes and languages, compresses, translates the existing result and restores the original', async () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const nodes = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1]!, new FakeNode()]));
    const $ = (id: string) => nodes[id]!;
    $('method-input').value = 'auto';
    const translations = [...html.matchAll(/data-i18n="([^"]+)"/g)].map(match => {
      const node = new FakeNode(); node.dataset.i18n = match[1]!; return node;
    });
    const root = { lang: '', dataset: {} as Record<string, string> };
    const storage = new Map<string, string>();
    const app = await buildServer();
    try {
      class Request {
        upload = { onload: () => {} };
        onload = () => {};
        onerror = () => {};
        status = 0;
        response = new Blob();
        path = '';
        headers: Record<string, string | undefined> = {};
        open(_method: string, path: string) { this.path = path; }
        getResponseHeader(name: string) { return this.headers[name.toLowerCase()] ?? null; }
        async send(data: FormData) {
          try {
            this.upload.onload();
            const file = data.get('file') as File;
            const method = data.get('method');
            const fields: [string, string][] = typeof method === 'string' ? [['method', method]] : [];
            const response = await app.inject({ method: 'POST', url: this.path,
              ...multipartBody([{ filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) }], fields) });
            this.status = response.statusCode;
            this.headers = Object.fromEntries(Object.entries(response.headers).map(([name,value]) => [name, Array.isArray(value) ? value.join(', ') : value === undefined ? undefined : String(value)]));
            this.response = new Blob([new Uint8Array(response.rawPayload)]);
            this.onload();
          } catch { this.onerror(); }
        }
      }
      vi.stubGlobal('document', { documentElement: root, getElementById: (id: string) => nodes[id],
        createElement: () => new FakeNode(), querySelector: () => null, querySelectorAll: () => translations });
      vi.stubGlobal('window', { addEventListener() {} });
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
      vi.stubGlobal('XMLHttpRequest', Request);
      await import('../client/main.js');
      expect(root.lang).toBe('ru');
      expect(root.dataset.theme).toBe('dark');
      expect($('result-stats').children).toHaveLength(4);
      expect($('download').hidden).toBe(true);
      $('theme-light').click();
      expect(root.dataset.theme).toBe('light');
      expect(storage.get('arxiv-theme')).toBe('light');
      $('language-en').click();
      expect(root.lang).toBe('en');
      expect(storage.get('arxiv-language')).toBe('en');
      expect($('drop-title').textContent).toBe('Drag and drop your file');

      const bytes = 'ARXIV Turbo test sample.\n'.repeat(512);
      $('file-input').files = [new File([bytes], 'sample.txt')];
      $('file-input').trigger('change');
      expect($('submit').disabled).toBe(false);
      await $('archive-form').trigger('submit');
      expect($('result-title').textContent).toBe('Archive ready');
      expect($('download').hidden).toBe(false);
      expect($('download').download).toBe('sample.txt.sarc');
      const archive = await (await fetch($('download').href)).blob();
      expect(archive.size).toBeLessThan(bytes.length);
      const oldHref = $('download').href;
      $('language-ru').click();
      expect($('result-title').textContent).toBe('Архив готов');
      expect($('result-stats').children[2]?.children[0]?.textContent).toBe('Коэффициент');
      expect($('download').href).toBe(oldHref);

      $('decompress-tab').click();
      expect($('download').hidden).toBe(true);
      expect($('method-section').hidden).toBe(true);
      $('file-input').files = [new File([archive], 'sample.txt.sarc')];
      $('file-input').trigger('change');
      await $('archive-form').trigger('submit');
      expect($('result-title').textContent).toBe('Оригинал восстановлен');
      expect($('integrity-text').textContent).toContain('SHA-256');
      expect(await (await fetch($('download').href)).text()).toBe(bytes);
      $('close-result').click();
      expect($('download').hidden).toBe(true);
      expect($('result-title').textContent).toBe('Результат');
      $('language-en').click();
      $('file-input').files = [new File(['bad archive'], 'bad.sarc')];
      $('file-input').trigger('change');
      await $('archive-form').trigger('submit');
      expect($('error').hidden).toBe(false);
      expect($('error').textContent).toMatch(/archive|format/i);
      expect($('download').hidden).toBe(true);

      $('compress-tab').click();
      $('method-input').value = 'rans2';
      $('method-input').trigger('change');
      expect($('method-note').textContent).toContain('gradually changing steps');
      const series = new Uint32Array(4096);
      let value = 0, step = 100;
      for (let i = 0; i < series.length; i++) {
        step += i % 3;
        value += step;
        series[i] = value;
      }
      $('file-input').files = [new File([series], 'series.bin')];
      $('file-input').trigger('change');
      await $('archive-form').trigger('submit');
      expect($('result-title').textContent).toBe('Archive ready');
      expect($('result-detail').textContent).toContain('rANS — second differences');
      $('language-ru').click();
      expect($('result-detail').textContent).toContain('rANS — вторые разности');
    } finally { await app.close(); }
  });
});
