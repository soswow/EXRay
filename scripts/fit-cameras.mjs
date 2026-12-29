/**
 * Writes src/camera-fits.json: camera matrices to linear Rec.709, calculated from published sensor
 * sensitivities, one per camera and light, with the white balance and color errors they predict.
 *
 *   node scripts/fit-cameras.mjs
 *       downloads the pinned data (git checks its hashes) and writes the table
 *   node scripts/fit-cameras.mjs --compare "Canon EOS R6" 1.7472 -0.8486 0.1014 …
 *       writes nothing: prints how another white-balanced camera RGB → Rec.709 matrix (9 values, by
 *       rows), such as LibRaw's rgb_cam, does on the same patches
 *
 * The method is in color-fit.mjs, and described for readers in docs/background/formulas.md.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daylight, errors, fitMatrix, heldOutErrors, illuminantA, scene, summary, WAVELENGTHS } from './color-fit.mjs';

const DATA = { repo: 'https://github.com/AcademySoftwareFoundation/rawtoaces-data', commit: 'e9b8503cf8a0641f40e5345d9757bde60c15f423' };
/** Only for the CIE daylight components, a table in its source. */
const CODE = { repo: 'https://github.com/AcademySoftwareFoundation/rawtoaces', commit: 'b8f96191cf99acafe7fba073a7e272efdc429aa7' };
const OUT = new URL('../src/camera-fits.json', import.meta.url);

/** Checks out one commit of a repository in a temporary directory. */
function checkout({ repo, commit }) {
  const dir = mkdtempSync(join(tmpdir(), 'exray-fit-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
  git('init', '-q');
  git('fetch', '-q', '--depth', '1', repo, commit);
  git('checkout', '-q', 'FETCH_HEAD');
  return dir;
}

const dataDir = checkout(DATA), codeDir = checkout(CODE);
const json = (path) => JSON.parse(readFileSync(join(dataDir, 'data', path), 'utf8'));
/** A file's spectra, one per column, at WAVELENGTHS. */
function spectra(path) {
  const rows = json(path).spectral_data.data.main;
  const at = WAVELENGTHS.map((w) => rows[w]);
  if (at.some((r) => !r?.length || !r.every(Number.isFinite))) throw new Error(`${path}: a wavelength is missing`);
  return at[0].map((_, c) => at.map((r) => r[c]));
}

function daylightComponents() {
  const text = readFileSync(join(codeDir, 'src/cpp/rawtoaces_core/define.h'), 'utf8');
  const table = text.slice(text.indexOf('s_series[54]')).split('};')[0];
  const rows = [...table.matchAll(/\{\s*(\d+),\s*\{([^}]*)\}\s*\}/g)].map((m) => [+m[1], ...m[2].split(',').map(Number)]);
  if (rows.length !== 54 || rows.some((r, i) => r.length !== 4 || r[0] !== 300 + 10 * i || !r.every(Number.isFinite))) {
    throw new Error('Unexpected daylight table in define.h');
  }
  return rows;
}

const series = daylightComponents();
/** The ids are those of LightId in src/camera-fits.ts. */
const lights = {
  D50: daylight(5000, series),
  D55: daylight(5500, series),
  D65: daylight(6500, series),
  D75: daylight(7500, series),
  A: illuminantA(),
  ISO7589: spectra('illuminant/iso7589_stutung_380_780_5.json')[0],
};
const observer = spectra('cmf/cmf_1931.json');
const patches = spectra('training/training_spectral.json');

const cameraFiles = readdirSync(join(dataDir, 'data/camera')).filter((f) => f.endsWith('.json')).sort();
const show = ({ mean, p95 }) => `mean ${mean.toFixed(2)}, 95th percentile ${p95.toFixed(2)}`;

const compare = process.argv.indexOf('--compare');
if (compare > 0) {
  const name = process.argv[compare + 1], m = process.argv.slice(compare + 2).map(Number);
  const file = cameraFiles.find((f) => {
    const { manufacturer, model } = json(`camera/${f}`).header;
    return `${manufacturer} ${model}` === name;
  });
  if (!file || m.length !== 9 || !m.every(Number.isFinite)) throw new Error('Usage: --compare "Make Model" and 9 numbers');
  const matrix = [0, 3, 6].map((i) => m.slice(i, i + 3));
  const scenes = Object.fromEntries(Object.entries(lights).map(([id, light]) => [id, scene(spectra(`camera/${file}`), light, observer, patches)]));
  const d65 = fitMatrix(scenes.D65);
  console.log(`${name}, CIEDE2000 over ${patches.length} patches`);
  for (const [id, s] of Object.entries(scenes)) {
    console.log(`${id}\n  given matrix          ${show(summary(errors(s, matrix)))}\n  fitted, held out      ${show(summary(heldOutErrors(s)))}\n  fitted for D65        ${show(summary(errors(s, d65)))}`);
  }
  process.exit();
}

const fixed = (v, digits) => Number(v.toFixed(digits));
const cameras = cameraFiles.map((f) => {
  const { manufacturer, model, document_creator, laboratory, document_creation_date, license } = json(`camera/${f}`).header;
  if (license !== 'Apache-2.0') throw new Error(`${f}: unexpected license ${license}`);
  const sensitivity = spectra(`camera/${f}`);
  if (sensitivity.length !== 3) throw new Error(`${f}: expected R, G and B`);
  // Files where every channel peaks at exactly 1 have lost the ratios between the channels, and
  // with them the white balance. The matrix doesn't need the ratios: each channel is balanced.
  const ratiosLost = sensitivity.every((s) => Math.max(...s) === 1);
  const fits = Object.fromEntries(Object.entries(lights).map(([id, light]) => {
    const s = scene(sensitivity, light, observer, patches);
    const { mean, p95 } = summary(heldOutErrors(s));
    const matrix = fitMatrix(s).flatMap(([r, g]) => {
      const [a, b] = [fixed(r, 5), fixed(g, 5)];
      return [a, b, fixed(1 - a - b, 5)]; // still adds up to 1 after rounding
    });
    return [id, { matrix, ...(ratiosLost ? {} : { wb: s.wb.map((v) => fixed(v, 4)) }), mean: fixed(mean, 2), p95: fixed(p95, 2) }];
  }));
  console.log(`${manufacturer} ${model}: ${Object.entries(fits).map(([id, v]) => `${id} ${v.mean.toFixed(2)} / ${v.p95.toFixed(2)}`).join(', ')}${ratiosLost ? ' (no white balance)' : ''}`);
  return { make: manufacturer, model, creator: document_creator, laboratory: laboratory ?? null, date: document_creation_date.slice(0, 10), fits };
});

const { make: makes, model: models } = json('aliases.json').data.camera;
const aliases = {
  makes,
  models: Object.entries(models).flatMap(([make, list]) =>
    Object.entries(list).map(([model, to]) => ({ make, model, to: [to.make, to.model], comment: to.comments }))),
};
for (const { to } of aliases.models) {
  if (!cameras.some((c) => c.make === to[0] && c.model === to[1])) throw new Error(`Alias for an unknown camera: ${to.join(' ')}`);
}

const notice =
  'Generated by scripts/fit-cameras.mjs; do not edit. Calculated from the camera sensitivities, reflectances, ISO 7589 light and ' +
  'aliases of rawtoaces-data and the CIE daylight components in rawtoaces (both Apache-2.0, Contributors to the rawtoaces Project), ' +
  'and the CIE 1931 standard colorimetric observer (CIE 2019, DOI 10.25039/CIE.DS.xvudnb9b, CC BY 4.0). See public/licenses/camera-fits.txt.';
const head = JSON.stringify({ notice, data: DATA, code: CODE, patches: patches.length, aliases }, null, 1);
// One line per light, so a changed fit is a readable diff.
const body = cameras.map(({ fits, ...c }) =>
  `  ${JSON.stringify(c).slice(0, -1)},"fits":{\n${Object.entries(fits).map(([id, v]) => `   "${id}":${JSON.stringify(v)}`).join(',\n')}\n  }}`);
writeFileSync(OUT, `${head.slice(0, -2)},\n "cameras": [\n${body.join(',\n')}\n ]\n}\n`);
console.log(`\n${cameras.length} cameras, ${aliases.models.length} model aliases → src/camera-fits.json`);
