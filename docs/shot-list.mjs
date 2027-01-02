/**
 * What each picture in docs/img shows; docs/shots.mjs takes them.
 *
 * file:     what is opened: `samples/` is openexr-images, `raw-samples/` holds the photos below
 * settings: the saved settings of the app (see saveSettings in main.ts) that differ from the defaults
 * samples:  color picker samples, as saved by samples.ts
 * run:      what to do once the image is open
 * clip:     the part of the window to keep: a selector, a rectangle or a function. Default: all of it
 * frames:   several pictures of the page side by side (or below each other, with `stack`)
 *
 * raw-samples: moon.cr3, spider.cr3 (Canon EOS R6), veranda.exr (an HDRI fused with rawfuse), and
 * StillLife-cut.exr, the first 2,200,000 bytes of ScanLines/StillLife.exr.
 */
const DESK = 'samples/ScanLines/Desk.exr';
const STILL = 'samples/ScanLines/StillLife.exr';
const CANDLE = 'samples/ScanLines/CandleGlass.exr';
const CARROTS = 'samples/ScanLines/Carrots.exr';
const BALL = 'samples/Beachball/multipart.0001.exr';
const MOON = 'raw-samples/moon.cr3';
const SPIDER = 'raw-samples/spider.cr3';
const VERANDA = 'raw-samples/veranda.exr';

/** Only the image, without the app around it, for comparing views. */
const picture = {
  clip: async (p) => {
    await p.bare();
    return p.imageRect();
  },
};
const PANEL = { info: true, infoWidth: 400 };
const TALL = [1280, 1800];
/** For RAW files, so that their toolbar has room for the longest labels, without the Light menu. */
const WIDE = [1680, 900];
/** Part of the info panel, from one heading to another. */
const info = (from, to) => ({ settings: PANEL, size: TALL, clip: (p) => p.section(from, to) });
const area = (name, x, y, r = 7) => ({ name, rect: { x0: x - r, y0: y - r, x1: x + r, y1: y + r }, corner: [true, true] });
const GRAYS = [['Black', 365, 104], ['Gray 1', 368, 134], ['Gray 2', 371, 163], ['Gray 3', 374, 193], ['Gray 4', 376, 222], ['White', 379, 251]].map((a) => area(...a));
/** Opens a toolbar menu and keeps the part of the window around it. */
const menu = (id, width, height) => ({
  run: (p) => p.press(`#${id} .picker-button`),
  clip: async (p) => {
    const r = await p.rect(`#${id}`);
    return { x: Math.max(0, r.x - 40), y: 0, width, height };
  },
});
/** Measures the slice of carrot in Carrots.exr with the color picker. */
const slice = async (p) => {
  await p.drag(...p.at(170, 238), ...p.at(238, 308));
  await p.settle(500);
};
/** Zooms the histogram around a place in it, given as a fraction of its width. */
const zoomHist = async (p, fx, wheels) => {
  const [x, y] = await p.hist(fx, 0.6);
  await p.move(x, y);
  for (let i = 0; i < wheels; i++) await p.mouse('mouseWheel', x, y, { deltaX: 0, deltaY: -200 });
};

export const shots = [
  // ---------- start ----------
  {
    name: 'hero', file: CARROTS, size: [1440, 1090], samples: [],
    settings: { mode: 'linear', clip: false, info: true, panel: 'picker', infoWidth: 372, gamut: true, histHeight: 200, histChannels: ['R', 'G', 'B'] },
    run: (p) => slice(p),
  },
  { name: 'empty', clip: '#viewport' },
  {
    name: 'files', settings: { files: true, filesWidth: 250, mode: 'linear', clip: false }, size: [1280, 800],
    run: async (p) => {
      // Files in the page's private storage, which the browser always lets it read.
      await p.eval(`(async () => {
        const root = await navigator.storage.getDirectory();
        const put = async (dir, name, url) => {
          const h = await dir.getFileHandle(name, { create: true }), w = await h.createWritable();
          await w.write(await (await fetch(url)).blob());
          await w.close();
          return h;
        };
        const dir = await root.getDirectoryHandle('Still lifes', { create: true });
        const entries = [{ name: dir.name, handle: dir, open: [''] }];
        for (const url of ${JSON.stringify([STILL, CARROTS, 'samples/ScanLines/Blobbies.exr'])}) await put(dir, url.split('/').pop(), url);
        await dir.getDirectoryHandle('Older', { create: true });
        for (const [name, url] of ${JSON.stringify([['spider.cr3', SPIDER], ['Desk.exr', DESK]])}) entries.push({ name, handle: await put(root, name, url), open: [] });
        await new Promise((done) => {
          const r = indexedDB.open('exray');
          r.onsuccess = () => {
            const t = r.result.transaction('entries', 'readwrite');
            for (const e of entries) t.objectStore('entries').add(e);
            t.oncomplete = () => done(r.result.close());
          };
        });
        location.reload();
      })()`).catch(() => {});
      await p.settle(1500);
      for (const name of ['Desk.exr', 'spider.cr3', 'StillLife.exr', 'Carrots.exr']) {
        await p.eval(`[...document.querySelectorAll('#files-list .file')].find((b) => b.textContent.endsWith(${JSON.stringify(name)})).click()`);
        // Its preview comes last.
        for (let i = 0; i < 300 && !(await p.eval(`!!document.querySelector('#files-list [aria-current] img') && document.getElementById('filename').textContent === ${JSON.stringify(name)}`)); i++) await p.settle(100);
      }
      await p.loaded();
    },
  },
  { name: 'first-open', file: DESK, settings: { logOf: 'luminance' } },
  {
    name: 'first-exposure', file: DESK, size: [760, 1100], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: [1, 10, 150].map((hi) => ({ run: (p) => p.window(null, hi), ...picture })),
  },
  {
    name: 'tour', file: SPIDER, size: WIDE, settings: { info: true, infoWidth: 320 },
    run: (p) => p.badges([
      ['#toggle-files', 1], ['#layer', 2], ['#sensor', 3], ['#raw-levels', 4], ['#mode', 5], ['#log-of', 6], ['#channel', 7], ['#clip', 8, 14],
      ['#panel', 9], ['#help', 10], ['#legend', 11], ['#zoom-label', 12, 0, -40], ['#sidebar', 13, 0, -150], ['#xscale', 14], ['#yscale', 15], ['#hist-channels', 16], ['#win-label', 17], ['#hist-overview', 18, 0, -14], ['#hist', 19, 0, -30], ['#toggle-hist', 20],
    ]),
  },

  // ---------- display ----------
  {
    name: 'modes', file: DESK, size: [760, 1100], settings: { histHeight: 140, clip: false },
    frames: ['log', 'linear', 'false'].map((mode) => ({ settings: { mode }, ...picture })),
  },
  {
    name: 'log-of', file: STILL, size: [1100, 1000], settings: { histHeight: 140, clip: false },
    frames: ['channel', 'luminance'].map((logOf) => ({ settings: { logOf }, ...picture })), width: 2000,
  },
  {
    name: 'screen-menu', file: DESK, size: [1280, 800], settings: { mode: 'linear', clip: false },
    run: (p) => p.press('#screen .picker-button'),
    clip: async (p) => {
      const r = await p.rect('#screen .picker-menu');
      return { x: r.x - 70, y: 0, width: r.width + 78, height: r.y + r.height + 20 };
    },
  },
  {
    name: 'black-point', file: 'samples/MultiResolution/Kapaa.exr', size: [1100, 1000], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: [false, true].map((blackPoint) => ({ settings: { blackPoint }, run: (p) => p.window(0.08, 1.2), ...picture })), width: 2000,
  },
  {
    name: 'encodings', file: CARROTS, size: [900, 800], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: ['srgb', 'g22', 'bt1886', 'none'].map((transfer) => ({ settings: { transfer }, ...picture })), width: 2200,
  },
  {
    name: 'colormaps', file: CANDLE, size: [760, 800], settings: { mode: 'false', histHeight: 140, clip: false },
    frames: ['turbo', 'viridis', 'inferno', 'gray'].map((colormap) => ({ settings: { colormap }, ...picture })), width: 2200,
  },
  { name: 'bands', file: CANDLE, settings: { mode: 'false', bands: true }, run: (p) => p.hover(420, 620) },
  { name: 'marks', file: DESK, settings: { logOf: 'luminance' }, run: (p) => p.window(0.01, 20) },
  { name: 'marks-false', file: DESK, settings: { mode: 'false' }, run: (p) => p.window(0.01, 20) },
  { name: 'isolate', file: DESK, settings: { logOf: 'luminance', isolate: true, clip: false }, run: (p) => p.window(5, 180) },
  { name: 'channels', file: CARROTS, size: [900, 800], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: ['rgb', 'r', 'g', 'b'].map((channel) => ({ settings: { channel }, ...picture })), width: 2200 },

  // ---------- histogram ----------
  {
    name: 'hist-parts', file: DESK, clip: '#hist-panel', settings: { histHeight: 300 },
    run: (p) => p.badges([['#hist-overview', 1, -580, -19], ['#hist', 2, 260, -194], ['#hist', 3, 185, -102], ['#hist', 4, 335, -130], ['#hist', 5, -120, -18], ['#hist', 6, -239, -68], ['#hist', 7, 535, -172]]),
  },
  {
    name: 'hist-x', file: SPIDER, clip: '#hist-panel', stack: true, settings: { histChannels: ['R', 'G', 'B'], histHeight: 230 },
    frames: ['log', 'linear', 'sqrt'].map((v) => ({ run: (p) => p.press(`#xscale [data-v="${v}"]`) })),
  },
  {
    name: 'hist-count', file: DESK, clip: '#hist-panel', stack: true, settings: { histHeight: 210 },
    frames: ['linear', 'sqrt', 'log'].map((v) => ({ run: (p) => p.press(`#yscale [data-v="${v}"]`) })),
  },
  {
    name: 'hist-per', file: MOON, clip: '#hist-panel', stack: true, settings: { histX: 'sqrt', histY: 'linear', histChannels: ['G'], histHeight: 210 },
    frames: ['value', 'axis'].map((v) => ({ run: (p) => p.press(`#countper [data-v="${v}"]`) })),
  },
  { name: 'hist-code', file: DESK, clip: '#hist-panel', run: (p) => zoomHist(p, 0.78, 27) },
  { name: 'hist-dn', file: MOON, clip: '#hist-panel', settings: { histChannels: ['G'] }, run: (p) => zoomHist(p, 0.8, 5) },
  { name: 'hist-spike', file: DESK, settings: { logOf: 'luminance' }, run: async (p) => p.move(...(await p.hist(0.8375, 0.75))) },
  { name: 'hist-select', file: STILL, settings: { logOf: 'luminance' }, run: async (p) => {
    const [x0, y] = await p.hist(0.62, 0.6), [x1] = await p.hist(0.86, 0.6);
    await p.drag(x0, y, x1, y, { shift: true });
  } },

  // ---------- probe and picker ----------
  { name: 'probe-exr', file: CARROTS, settings: { mode: 'linear' }, run: (p) => p.hover(338, 193), clip: '#probe' },
  { name: 'probe-desk', file: DESK, settings: { mode: 'linear' }, run: (p) => p.hover(331, 336), clip: '#probe' },
  { name: 'probe-mosaic', file: SPIDER, settings: { mode: 'linear' }, run: async (p) => { await p.zoom(1703, 2718, 24); await p.hover(1703, 2718); }, clip: '#probe' },
  { name: 'probe-demosaiced', file: SPIDER, settings: { mode: 'linear', sensor: 'demosaic' }, run: async (p) => { await p.zoom(1703, 2718, 24); await p.hover(1703, 2718); }, clip: '#probe' },
  { name: 'picker', file: CARROTS, settings: { mode: 'linear', info: true, panel: 'picker', infoWidth: 440, clip: false }, samples: GRAYS },
  {
    name: 'picker-area', file: CARROTS, settings: { mode: 'linear', info: true, panel: 'picker', infoWidth: 440, clip: false }, samples: [],
    run: async (p) => {
      await p.zoom(355, 178, 5);
      const [x0, y0] = p.at(331, 186), [x1, y1] = p.at(346, 200);
      await p.drag(x0, y0, x1, y1);
      await p.move(x1 - 10, y1 - 10);
    },
  },
  { name: 'picker-raw', file: SPIDER, settings: { mode: 'linear', info: true, panel: 'picker', infoWidth: 460, clip: false }, samples: [{ name: 'Leaf', rect: { x0: 1200, y0: 1700, x1: 1327, y1: 1827 }, corner: [true, true] }], size: [1440, 960] },

  {
    name: 'picker-values', file: SPIDER, size: [1440, 960],
    settings: { mode: 'linear', sensor: 'demosaic', highlights: 'recorded', info: true, panel: 'picker', infoWidth: 460, clip: false },
    samples: [{ name: 'Highlight', rect: { x0: 2759, y0: 3448, x1: 2759, y1: 3448 }, corner: [true, true] }],
    run: async (p) => {
      await p.press('#layer .picker-button');
      await p.eval(`[...document.querySelectorAll('#layer button')].find((b) => b.textContent.startsWith('Linear Rec.709 primaries')).click()`);
      await p.settle(500);
      await p.loaded();
      await p.press('.all-values summary');
      await p.settle(500);
      // The green of Rec.709, the second number after the matrix.
      const r = await p.eval(`(() => { const r = document.querySelector(\`.all-values [data-tip*="709's green"]\`).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      await p.move(...r);
    },
    clip: '#sidebar',
  },
  {
    name: 'diagrams', file: CARROTS, size: [1280, 1560], settings: { mode: 'linear', info: true, panel: 'picker', infoWidth: 440, gamut: true }, samples: [],
    frames: ['uv', 'xy'].map((gamutDiagram) => ({ settings: { gamutDiagram }, run: slice })),
    clip: async (p) => {
      // Both as high as the higher one, xy, without the samples below.
      await p.eval(`document.head.insertAdjacentHTML('beforeend', '<style>#gamut ~ * { display: none !important }</style>')`);
      const r = await p.rect('#gamut');
      return { x: r.x - 12, y: r.y - 8, width: r.width + 24, height: 765 };
    },
  },
  {
    name: 'diagram-pixel', file: 'samples/TestImages/WideColorGamut.exr', size: [1280, 1300], settings: { mode: 'linear', info: true, panel: 'picker', infoWidth: 400, gamut: true }, samples: [],
    run: (p) => p.hover(180, 330),
    clip: async (p) => {
      const a = await p.rect('#sidebar'), b = await p.rect('#gamut');
      return { ...a, height: b.y + b.height - a.y + 8 };
    },
  },

  // ---------- info panel ----------
  { name: 'info-image', file: CARROTS, ...info('Image', 'Color') },
  { name: 'info-color', file: CARROTS, ...info('Color', 'Luminance') },
  { name: 'info-range', file: DESK, ...info('Luminance', 'All header') },
  { name: 'info-header', file: CARROTS, ...info('All header'), run: (p) => p.eval(`document.querySelector('#info details').open = true`) },

  // ---------- layers, alpha, gamut, special values ----------
  { name: 'part-menu', file: BALL, settings: { clip: false }, ...menu('part', 760, 440) },
  {
    name: 'layers', file: BALL, size: [1300, 1000], settings: { histHeight: 140, clip: false, mode: 'false' },
    frames: [
      { settings: { mode: 'linear' }, run: (p) => p.settle(), ...picture },
      { settings: { mode: 'false' }, run: (p) => part(p, 5), ...picture },
      { settings: { mode: 'log' }, run: (p) => part(p, 3), ...picture },
    ], width: 2000,
  },
  { name: 'depth', file: 'samples/v2/Stereo/composited.exr', settings: { mode: 'false', bands: true, info: true }, run: (p) => part(p, 1) },
  { name: 'source-layer', file: VERANDA, settings: { mode: 'false', bands: false }, run: async (p) => { await layer(p, 'ch:source'); await p.window(1, 4); } },
  {
    name: 'alpha', file: CANDLE, size: [900, 900], settings: { histHeight: 140, clip: false, logOf: 'luminance' },
    frames: ['rgb', 'a'].map((channel) => ({ settings: { channel, mode: channel === 'a' ? 'linear' : 'log' }, run: (p) => (channel === 'a' ? p.window(null, 1) : null), ...picture })), width: 2000,
  },
  { name: 'gamut', file: 'samples/TestImages/WideColorGamut.exr', settings: { mode: 'linear' }, run: async (p) => { await p.press('#win-full'); await p.hover(180, 330); } },
  {
    name: 'xyz', file: 'samples/Chromaticities/XYZ.exr', settings: { mode: 'linear', info: true },
    run: async (p) => { await p.window(null, 1); await p.hover(230, 200); },
  },
  { name: 'nan', file: 'samples/TestImages/BrightRingsNanInf.exr', settings: { info: true, infoWidth: 330 }, run: async (p) => { await p.zoom(400, 400, 4); await p.eval(`[...document.querySelectorAll('#info h2')].at(-1).scrollIntoView()`); } },
  { name: 'damaged', file: 'raw-samples/StillLife-cut.exr', settings: { logOf: 'luminance' } },

  // ---------- HDRI ----------
  {
    name: 'sun', file: VERANDA, size: [760, 900], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: [1, 100, 10000].map((hi) => ({ settings: {}, run: async (p) => { await p.window(null, hi); await p.zoom(1985, 1590, 0.4); }, ...picture })), width: 2000,
  },
  { name: 'sun-peak', file: VERANDA, settings: { mode: 'false', bands: true }, run: async (p) => { await p.window(0.1, 80000); await p.zoom(2000, 1612, 1.6); await p.hover(2000, 1612); } },
  { name: 'stage', file: 'samples/MultiResolution/StageEnvLatLong.exr', settings: { mode: 'false', bands: true, isolate: true, clip: false }, run: (p) => p.window(16, 4096) },

  // ---------- RAW ----------
  { name: 'raw-open', file: SPIDER, size: WIDE, settings: { mode: 'linear', rawModeChosen: '709', clip: false } },
  { name: 'raw-mode-menu', file: SPIDER, size: WIDE, settings: { mode: 'linear' }, ...menu('layer', 620, 276) },
  { name: 'raw-wb-menu', file: SPIDER, size: WIDE, settings: { mode: 'linear' }, ...menu('wb', 620, 520) },
  { name: 'raw-light-menu', file: SPIDER, size: [1880, 900], settings: { mode: 'linear', rawModeChosen: 'fit' }, ...menu('light', 620, 480) },
  { name: 'raw-fit-info', file: SPIDER, size: TALL, settings: { ...PANEL, rawModeChosen: 'fit' }, clip: (p) => p.rows('Fitted matrix', 'Expected error') },
  { name: 'raw-sensor-menu', file: SPIDER, size: WIDE, settings: { mode: 'linear' }, ...menu('sensor', 620, 230) },
  {
    name: 'raw-modes', file: SPIDER, size: [760, 1100], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: ['cam', 'wb', '709'].map((rawModeChosen) => ({ settings: { rawModeChosen }, ...picture })), width: 2000,
  },
  { name: 'raw-highlights-menu', file: SPIDER, size: WIDE, settings: { mode: 'linear' }, ...menu('highlights', 620, 290) },
  {
    name: 'highlights', file: SPIDER, size: [900, 900], settings: { mode: 'linear', rawModeChosen: '709', sensor: 'demosaic', histHeight: 140, clip: false },
    frames: ['recorded', 'white', 'rebuilt'].map((highlights) => ({ settings: { highlights }, run: async (p) => { await p.window(null, 1.14); await p.zoom(2749, 3364, 5); }, ...picture })), width: 2000,
  },
  {
    name: 'hist-highlights', file: SPIDER, clip: '#hist-panel', settings: { rawModeChosen: '709', histHeight: 260, mode: 'linear' },
    run: async (p) => { await p.press('#yscale [data-v="log"]'); await zoomHist(p, 0.953, 7); const [x, y] = await p.hist(0.5, 0.6); await p.mouse('mouseWheel', x, y, { deltaX: 560, deltaY: 0 }); await zoomHist(p, 0.76, 3); await p.move(700, 20); },
  },
  { name: 'probe-highlights', file: SPIDER, settings: { mode: 'linear', sensor: 'demosaic' }, run: async (p) => { await p.zoom(2749, 3364, 24); await p.hover(2749, 3364); }, clip: '#probe' },
  {
    name: 'mosaic', file: SPIDER, size: [900, 900], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: [1, 8, 40].map((k) => ({ settings: {}, run: (p) => p.zoom(1703, 2718, k), ...picture })), width: 2000,
  },
  {
    name: 'mosaic-vs', file: SPIDER, size: [900, 900], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: ['mosaic', 'demosaic'].map((sensor) => ({ settings: { sensor }, run: (p) => p.zoom(1703, 2718, 16), ...picture })), width: 1800,
  },
  { name: 'raw-levels', file: MOON, ...info('Levels', 'Processing') },
  { name: 'raw-areas', file: MOON, ...info('Sensor area', 'Levels') },
  { name: 'raw-processing', file: MOON, ...info('Processing', 'Luminance') },
  { name: 'raw-photosites', file: MOON, ...info('Photosites') },
  { name: 'raw-chip', file: MOON, size: WIDE, ...menu('raw-levels', 620, 470), run: async (p) => { await level(p, 'white', 'linear'); await p.eval('document.activeElement.blur()'); } },
  {
    name: 'raw-border', file: MOON, size: WIDE, settings: { ...PANEL, logOf: 'channel' },
    run: async (p) => { await level(p, 'crop', 'full'); await p.press('#raw-levels .picker-button'); await p.zoom(150, 110, 2.6); await p.move(700, 20); },
  },
  {
    name: 'moon-exposures', file: MOON, size: [1000, 900], settings: { mode: 'linear', histHeight: 140, clip: false },
    frames: [16383, 2700].map((dn) => ({ run: (p) => p.window(null, dn), ...picture })), width: 2000,
  },
  { name: 'moon-clipped', file: MOON, size: WIDE, settings: { mode: 'linear', sensor: 'mosaic' }, run: async (p) => { await p.window(null, 16383); await p.zoom(2185, 2050, 6); await p.hover(2185, 2049); } },
  { name: 'moon-hist', file: MOON, clip: '#hist-panel', settings: { histChannels: ['R', 'G', 'B'], histY: 'log', histHeight: 300 } },
];

/** Shows another part or layer of the file. */
async function choose(p, id, value) {
  await p.press(`#${id} .picker-button`);
  await p.press(`#${id} [data-id="${value}"]`);
  await p.settle(300);
  // The view stays where it was, for a part that can have another size.
  await p.key('f');
  await p.loaded();
}
/** Chooses a sensor area (`crop`), black or white level. The menu stays open. */
async function level(p, group, id) {
  await p.press('#raw-levels .picker-button');
  await p.press(`#raw-levels [data-group="${group}"][data-id="${id}"]`);
  await p.settle(600);
  await p.loaded();
}
const part = (p, i) => choose(p, 'part', i);
const layer = (p, id) => choose(p, 'layer', id);
