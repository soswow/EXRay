/**
 * Takes the pictures in docs/img from the running app, with an installed Google Chrome.
 *
 *   npm run dev -- --port 5193 --strictPort     (in another terminal)
 *   node docs/shots.mjs                         all pictures
 *   node docs/shots.mjs desk probe              only those whose name starts with a word given
 *
 * Needs `samples`, a link to a checkout of openexr-images, and `raw-samples`, with the photos
 * named in shot-list.mjs. Both are ignored by git. ImageMagick
 * and `cwebp` write the files.
 */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shots } from './shot-list.mjs';

const APP = process.env.EXRAY_URL ?? 'http://localhost:5193/';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = process.env.OUT ?? join(dirname(fileURLToPath(import.meta.url)), 'img');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts Chrome without a window and returns a function that sends it DevTools commands. */
async function startChrome(profile) {
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--force-color-profile=srgb', '--hide-scrollbars', '--no-first-run', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    let text = '';
    chrome.stderr.on('data', (d) => {
      const m = /ws:\/\/[^\s]+/.exec((text += d));
      if (m) resolve(m[0]);
    });
    chrome.on('exit', () => reject(new Error(`Chrome didn't start:\n${text}`)));
  });
  const ws = new WebSocket(url);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message));
    else w.resolve(m.result);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { chrome, send };
}

/** One page of the app, with what the shots need: real mouse and key events, in image coordinates too. */
class Page {
  view = null;
  constructor(send) {
    this.send = send;
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  settle = (ms = 250) => sleep(ms);
  rect = (selector) => this.eval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
  async mouse(type, x, y, more = {}) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, ...more });
  }
  move = (x, y) => this.mouse('mouseMoved', x, y);
  async click(x, y) {
    await this.move(x, y);
    await this.mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    await this.mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
  }
  async drag(x0, y0, x1, y1, { button = 'left', shift = false } = {}) {
    const buttons = button === 'middle' ? 4 : 1, modifiers = shift ? 8 : 0;
    await this.mouse('mouseMoved', x0, y0, { modifiers });
    await this.mouse('mousePressed', x0, y0, { button, buttons, clickCount: 1, modifiers });
    for (let i = 1; i <= 6; i++) await this.mouse('mouseMoved', x0 + ((x1 - x0) * i) / 6, y0 + ((y1 - y0) * i) / 6, { button, buttons, modifiers });
    await this.mouse('mouseReleased', x1, y1, { button, modifiers });
  }
  /** Clicks the element, for buttons whose place doesn't matter. */
  press = (selector) => this.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
  async key(key) {
    await this.eval(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true })); 0`);
  }
  /** Types a display window; null leaves a side as it is. */
  window = async (lo, hi) => {
    for (const [id, v] of [['win-lo', lo], ['win-hi', hi]]) {
      if (v === null) continue;
      await this.eval(`(() => { const i = document.getElementById('${id}'); i.focus(); i.value = '${v}'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); i.blur(); })()`);
    }
  };
  async loaded() {
    for (let i = 0; i < 600; i++) {
      const s = await this.eval(`({ busy: !document.getElementById('busy').hidden, name: document.getElementById('filename').textContent, zoom: document.getElementById('zoom-label').textContent })`);
      if (!s.busy && s.name && /×/.test(s.zoom)) break;
      await sleep(100);
    }
    await sleep(400);
    await this.fitted();
  }
  /** Where the image is after Fit, as in fitImage() in main.ts. */
  async fitted() {
    const [w, h] = /(\d+)×(\d+)/.exec(await this.eval(`document.getElementById('zoom-label').textContent`)).slice(1).map(Number);
    const v = await this.rect('#viewport');
    const scale = Math.min(v.width / w, v.height / h) * 0.96;
    this.view = { scale, x: v.x + (v.width - w * scale) / 2, y: v.y + (v.height - h * scale) / 2 };
  }
  /** The middle of an image pixel, on the page. */
  at = (ix, iy) => [this.view.x + (ix + 0.5) * this.view.scale, this.view.y + (iy + 0.5) * this.view.scale];
  hover = (ix, iy) => this.move(...this.at(ix, iy));
  /** Zooms so that image pixel (ix, iy) is in the middle of the view, at `scale` page px per image px. */
  async zoom(ix, iy, scale) {
    const v = await this.rect('#viewport');
    const cx = v.x + v.width / 2, cy = v.y + v.height / 2;
    const [px, py] = this.at(ix, iy);
    await this.mouse('mouseMoved', cx, cy, {});
    await this.drag(cx, cy, cx + (cx - px), cy + (cy - py), { button: 'middle' });
    // Twice what zoomAt() in main.ts needs: the page gets half of it at a device scale of 2.
    const delta = (-2 * Math.log(scale / this.view.scale)) / 0.0015, n = Math.ceil(Math.abs(delta) / 100);
    for (let i = 0; i < n; i++) await this.mouse('mouseWheel', cx, cy, { deltaX: 0, deltaY: delta / n });
    await sleep(150);
    this.view = { scale, x: cx - (ix + 0.5) * scale, y: cy - (iy + 0.5) * scale };
  }
  /** The part of the view the image covers. */
  async imageRect(pad = 0) {
    const v = await this.rect('#viewport'), [w, h] = await this.size();
    const x0 = Math.max(v.x, this.view.x - pad), y0 = Math.max(v.y, this.view.y - pad);
    const x1 = Math.min(v.x + v.width, this.view.x + w * this.view.scale + pad), y1 = Math.min(v.y + v.height, this.view.y + h * this.view.scale + pad);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  size = async () => /(\d+)×(\d+)/.exec(await this.eval(`document.getElementById('zoom-label').textContent`)).slice(1).map(Number);
  /** Leaves only the image in the view: no legend, zoom label or probe. */
  bare = () => this.eval(`document.head.insertAdjacentHTML('beforeend', '<style>#legend, #zoom-label, #probe { display: none !important }</style>')`);
  /** Numbers the elements: { selector: number }. `at` moves a badge: [selector, number, dx, dy]. */
  badges = (list) => this.eval(`for (const [sel, n, dx = 0, dy = 0] of ${JSON.stringify(list)}) {
    const r = document.querySelector(sel).getBoundingClientRect(), b = document.createElement('div');
    b.textContent = n;
    b.style.cssText = 'position:fixed;z-index:999;width:22px;height:22px;border-radius:11px;background:#ff4d8d;color:#fff;font:700 13px/22px system-ui;text-align:center;box-shadow:0 0 0 2px #15161a';
    b.style.left = r.x + r.width / 2 - 11 + dx + 'px'; b.style.top = r.y + r.height - 6 + dy + 'px';
    document.body.append(b);
  }`);
  /** From the heading that starts with \`from\` in the info panel to the next one (or \`to\`). */
  section = (from, to) => this.eval(`(() => {
    const el = document.querySelector('#info'), hs = [...el.querySelectorAll('h2, details')];
    const i = hs.findIndex((h) => h.textContent.startsWith(${JSON.stringify('@F')}));
    hs[i].scrollIntoView({ block: 'start' });
    const j = ${JSON.stringify('@T')} ? hs.findIndex((h) => h.textContent.startsWith(${JSON.stringify('@T')})) : i + 1;
    const a = hs[i].getBoundingClientRect(), p = document.querySelector('#sidebar').getBoundingClientRect();
    const b = j > 0 && hs[j] ? hs[j].getBoundingClientRect().y : el.getBoundingClientRect().bottom;
    return { x: p.x, y: a.y - 8, width: p.width, height: Math.min(b, p.bottom) - a.y + 4 };
  })()`.replaceAll('@F', from).replaceAll('@T', to ?? ''));
  /** From one row of the info panel to another, given by their names. */
  rows = (from, to) => this.eval(`(() => {
    const names = [...document.querySelectorAll('#info dt')], row = (t) => names.find((e) => e.textContent === t);
    const first = row(${JSON.stringify('@F')}), last = row(${JSON.stringify('@T')}).nextElementSibling;
    first.scrollIntoView({ block: 'start' });
    const p = document.querySelector('#sidebar').getBoundingClientRect(), y = first.getBoundingClientRect().y - 1;
    return { x: p.x, y, width: p.width, height: last.getBoundingClientRect().bottom + 1 - y };
  })()`.replaceAll('@F', from).replaceAll('@T', to));
  /** A place in the histogram, as fractions of its size. */
  async hist(fx, fy) {
    const r = await this.rect('#hist');
    return [r.x + r.width * fx, r.y + r.height * fy];
  }
}

const words = process.argv.slice(2);
const wanted = shots.filter((s) => !words.length || words.some((w) => s.name.startsWith(w)));
const profile = mkdtempSync(join(tmpdir(), 'exray-shots-'));
mkdirSync(OUT, { recursive: true });
const { chrome, send } = await startChrome(profile);
let failed = 0;

async function take(s) {
  // Its own profile, since the app saves its settings and pages are taken in parallel.
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = new Page((method, params) => send(method, params, sessionId));
  const [width, height] = s.size ?? [1280, 800];
  await page.send('Page.enable');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  // One picture, or several of the same page side by side.
  const files = [];
  const frames = s.frames ?? [s];
  for (const [i, f] of frames.entries()) {
    const file = f.file ?? s.file;
    if (i === 0 || f.file || f.settings) {
      const settings = { info: false, histHeight: 260, ...s.settings, ...f.settings };
      const samples = s.samples ? `localStorage.setItem('exray:samples:${file.split('/').pop()}', ${JSON.stringify(JSON.stringify(s.samples))});` : '';
      // A page saves its settings when it is left, so they are set before the next one starts.
      const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `localStorage.clear(); localStorage.setItem('exray:settings', ${JSON.stringify(JSON.stringify(settings))}); ${samples}`,
      });
      await page.send('Page.navigate', { url: file ? `${APP}?url=${encodeURIComponent(file)}&shot=${s.name}${i}` : APP });
      await sleep(400);
      if (file) await page.loaded();
      await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
    await f.run?.(page);
    await sleep(s.wait ?? 400);
    if (process.env.TEXT) console.log(`## ${s.name} ${i}\n` + await page.eval(`[...document.querySelectorAll('#probe:not([hidden]), #info, #reading, #gamut, #samples, #hist-tip:not([hidden]), #error:not([hidden])')].filter((e) => e.offsetParent).map((e) => e.innerText).join('\\n---\\n')`));
    const c = f.clip ?? s.clip;
    const r = typeof c === 'string' ? await page.rect(c) : typeof c === 'function' ? await c(page) : c;
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: r && { ...r, scale: 1 } });
    files.push(join(profile, `${s.name}-${i}.png`));
    writeFileSync(files.at(-1), Buffer.from(data, 'base64'));
  }
  await send('Target.disposeBrowserContext', { browserContextId });
  let png = files[0];
  if (files.length > 1 || s.width) {
    png = join(profile, `${s.name}.png`);
    const gap = files.flatMap((f, i) => (i ? ['(', f, '-gravity', s.stack ? 'North' : 'NorthWest', '-background', 'none', '-splice', s.stack ? '0x16' : '16x0', ')'] : [f]));
    execFileSync('magick', [...gap, '-background', 'none', s.stack ? '-append' : '+append', ...(s.width ? ['-resize', `${s.width}x>`] : []), png]);
  }
  execFileSync('cwebp', ['-quiet', '-q', String(s.quality ?? 80), '-m', '6', '-sharp_yuv', png, '-o', join(OUT, `${s.name}.webp`)]);
  console.log(`${s.name}.webp`);
}

try {
  // A few at a time; large photos take about a gigabyte each.
  const queue = [...wanted];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let s; (s = queue.shift()); ) {
      await take(s).catch((e) => {
        failed++;
        console.error(`${s.name}: ${e.message}`);
      });
    }
  }));
} finally {
  // Asked to quit, Chrome can take its time; all it holds is the temporary profile.
  const gone = new Promise((r) => chrome.on('exit', r));
  send('Browser.close').catch(() => {});
  const timer = setTimeout(() => chrome.kill('SIGKILL'), 2000);
  await gone;
  clearTimeout(timer);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
