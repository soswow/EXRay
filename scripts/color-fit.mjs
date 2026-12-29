/**
 * The color math behind src/camera-fits.json: lights, the CIE 1931 observer, the matrix fit and its
 * errors. Used by fit-cameras.mjs and by the tests; the app itself never fits anything.
 *
 * Spectra are arrays sampled at 380–780 nm in 5 nm steps (WAVELENGTHS). Matrices are arrays of rows.
 */
import { runnerImport } from 'vite';

// The app's own matrices, so the fit ends in exactly the Rec.709 that the app shows.
const { bradford, mul3, REC709_CHROMATICITIES, rgbToXyz } = (await runnerImport('./src/exr-header.ts')).module;

export const WAVELENGTHS = Array.from({ length: 81 }, (_, i) => 380 + 5 * i);

const times = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---------- lights ----------

/**
 * A CIE daylight illuminant (CIE 015:2018, 4.1.2) from its nominal color temperature and the
 * daylight components, `series`: rows of [wavelength, S0, S1, S2], every 10 nm. The temperature is
 * corrected for the change of c2 since D50…D75 were defined (6500 K → 6503.6 K), M1 and M2 are
 * rounded to three decimals, and the 5 nm values are interpolated linearly, as the CIE does for its tables.
 */
export function daylight(nominal, series) {
  const t = 1000 / (nominal * (1.4388 / 1.438));
  const x = 1000 / t <= 7000
    ? 0.244063 + 0.09911 * t + 2.9678 * t ** 2 - 4.607 * t ** 3
    : 0.23704 + 0.24748 * t + 1.9018 * t ** 2 - 2.0064 * t ** 3;
  const y = -3 * x * x + 2.87 * x - 0.275;
  const d = 0.0241 + 0.2562 * x - 0.7341 * y;
  const round = (v) => Math.round(v * 1000) / 1000;
  const m1 = round((-1.3515 - 1.7703 * x + 5.9114 * y) / d);
  const m2 = round((0.03 - 31.4424 * x + 30.0717 * y) / d);
  const at = new Map(series.map(([w, s0, s1, s2]) => [w, s0 + m1 * s1 + m2 * s2]));
  return WAVELENGTHS.map((w) => (at.has(w) ? at.get(w) : (at.get(w - 5) + at.get(w + 5)) / 2));
}

/** CIE standard illuminant A by its definition (ISO/CIE 11664-2): a Planckian radiator, 2856 K today. */
export const illuminantA = () =>
  WAVELENGTHS.map((w) => 100 * (560 / w) ** 5 * (Math.expm1(1.435e7 / (2848 * 560)) / Math.expm1(1.435e7 / (2848 * w))));

// ---------- color difference ----------

const WHITE = [REC709_CHROMATICITIES[6] / REC709_CHROMATICITIES[7], 1, (1 - REC709_CHROMATICITIES[6] - REC709_CHROMATICITIES[7]) / REC709_CHROMATICITIES[7]];
const RGB_TO_XYZ = rgbToXyz(REC709_CHROMATICITIES);

/** CIE 1976 L*a*b* of an XYZ (Y = 1 for white), against the D65 white of Rec.709. */
export function lab(xyz) {
  const [x, y, z] = xyz.map((v, i) => {
    const t = v / WHITE[i];
    return t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116;
  });
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** CIEDE2000 (kL = kC = kH = 1), after Sharma, Wu and Dalal 2005. */
export function ciede2000([L1, a1, b1], [L2, a2, b2]) {
  const rad = Math.PI / 180, pow7 = (c) => Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7));
  const g = 0.5 * (1 - pow7((Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2));
  const A1 = a1 * (1 + g), A2 = a2 * (1 + g);
  const C1 = Math.hypot(A1, b1), C2 = Math.hypot(A2, b2);
  const hue = (a, b) => (Math.atan2(b, a) / rad + 360) % 360;
  const h1 = hue(A1, b1), h2 = hue(A2, b2);
  const gray = C1 * C2 === 0;
  let dh = gray ? 0 : h2 - h1;
  if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dL = L2 - L1, dC = C2 - C1, dH = 2 * Math.sqrt(C1 * C2) * Math.sin((dh / 2) * rad);
  const L = (L1 + L2) / 2, C = (C1 + C2) / 2;
  const h = gray ? h1 + h2 : Math.abs(h1 - h2) <= 180 ? (h1 + h2) / 2 : h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2;
  const T = 1 - 0.17 * Math.cos((h - 30) * rad) + 0.24 * Math.cos(2 * h * rad) + 0.32 * Math.cos((3 * h + 6) * rad) - 0.2 * Math.cos((4 * h - 63) * rad);
  const SL = 1 + (0.015 * (L - 50) ** 2) / Math.sqrt(20 + (L - 50) ** 2), SC = 1 + 0.045 * C, SH = 1 + 0.015 * C * T;
  const RT = -2 * pow7(C) * Math.sin(60 * Math.exp(-(((h - 275) / 25) ** 2)) * rad);
  return Math.sqrt((dL / SL) ** 2 + (dC / SC) ** 2 + (dH / SH) ** 2 + RT * (dC / SC) * (dH / SH));
}

// ---------- camera and reference ----------

/**
 * What a camera and the CIE 1931 observer make of each patch under a light.
 * `sensitivity` is [r, g, b] and `observer` [x, y, z], each a spectrum; `patches` are reflectances.
 */
export function scene(sensitivity, light, observer, patches) {
  const lit = (s) => s.map((v, i) => v * light[i]);
  const cam = sensitivity.map(lit), eye = observer.map(lit);
  const sum = (s) => s.reduce((a, v) => a + v, 0);
  const response = cam.map(sum), k = sum(eye[1]);
  const adapt = bradford(eye.map((s) => sum(s) / k), WHITE);
  return {
    /** White balance the camera would need for this light: R and B gains, relative to G. */
    wb: [response[1] / response[0], response[1] / response[2]],
    /** White-balanced camera RGB per patch; a perfect white is 1, 1, 1. */
    rgb: patches.map((p) => cam.map((s, c) => dot(s, p) / response[c])),
    /** The patch as the observer sees it, adapted to D65, in L*a*b*. */
    lab: patches.map((p) => lab(times(adapt, eye.map((s) => dot(s, p) / k)))),
  };
}

const all = (s) => s.rgb.map((_, i) => i);

/** CIEDE2000 between the reference and camera RGB through `matrix` (to linear Rec.709), per patch. */
export function errors(s, matrix, patches = all(s)) {
  const m = mul3(RGB_TO_XYZ, matrix);
  return patches.map((p) => ciede2000(s.lab[p], lab(times(m, s.rgb[p]))));
}

/** Mean and 95th percentile: the smallest error that at least 95% of the patches don't exceed. */
export function summary(e) {
  const sorted = [...e].sort((a, b) => a - b);
  return { mean: e.reduce((a, b) => a + b, 0) / e.length, p95: sorted[Math.ceil(0.95 * e.length) - 1] };
}

// ---------- fit ----------

/** Two free values per row; the third makes the row add up to 1, so a balanced gray stays gray. */
const toMatrix = (q) => [0, 2, 4].map((i) => [q[i], q[i + 1], 1 - q[i] - q[i + 1]]);

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const f = M[j][i] / M[i][i];
      for (let c = i; c <= n; c++) M[j][c] -= f * M[i][c];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/**
 * The matrix from white-balanced camera RGB to linear Rec.709 with the least sum of squared L*a*b*
 * differences over `patches`, by damped Gauss–Newton (Levenberg–Marquardt) from the matrix `start`.
 */
export function fitMatrix(s, patches = all(s), start = [[1.6, -0.5], [-0.1, 1.4], [0, -0.4]]) {
  /** The squared difference and, for a step, its gradient and the Gauss–Newton approximation of its curvature. */
  const measure = (q, slopes) => {
    const g = new Float64Array(6), H = new Float64Array(36), J = [0, 1, 2].map(() => new Float64Array(6));
    let cost = 0;
    for (const p of patches) {
      const [r, gr, b] = s.rgb[p], u = [r - b, gr - b];
      const rgb = [0, 2, 4].map((i) => b + q[i] * u[0] + q[i + 1] * u[1]);
      const xyz = times(RGB_TO_XYZ, rgb), diff = lab(xyz).map((v, i) => v - s.lab[p][i]);
      cost += dot(diff, diff);
      if (!slopes) continue;
      const f = xyz.map((v, i) => {
        const t = v / WHITE[i];
        return (t > 216 / 24389 ? 1 / (3 * Math.cbrt(t) ** 2) : 24389 / 27 / 116) / WHITE[i];
      });
      for (let j = 0; j < 6; j++) {
        const [x, y, z] = f.map((v, i) => v * RGB_TO_XYZ[i][j >> 1] * u[j & 1]);
        [J[0][j], J[1][j], J[2][j]] = [116 * y, 500 * (x - y), 200 * (y - z)];
      }
      for (let i = 0; i < 6; i++) {
        for (let c = 0; c < 3; c++) g[i] += J[c][i] * diff[c];
        for (let j = 0; j < 6; j++) H[i * 6 + j] += J[0][i] * J[0][j] + J[1][i] * J[1][j] + J[2][i] * J[2][j];
      }
    }
    return { cost, g, H };
  };
  let q = start.flatMap((row) => row.slice(0, 2)), at = measure(q, true), damping = 1e-2;
  for (let step = 0; step < 200 && damping < 1e12; step++) {
    const A = q.map((_, i) => q.map((_, j) => at.H[i * 6 + j] * (i === j ? 1 + damping : 1)));
    const move = solve(A, [...at.g].map((v) => -v));
    const next = q.map((v, i) => v + move[i]), { cost } = measure(next, false);
    if (!(cost < at.cost)) {
      damping *= 5;
      continue;
    }
    const done = at.cost - cost < 1e-12 * at.cost;
    [q, at, damping] = [next, measure(next, true), damping / 5];
    if (done) break;
  }
  return toMatrix(q);
}

/** Errors of patches the fit hasn't seen: 10 fits, each leaving out the patches with one index mod 10. */
export function heldOutErrors(s) {
  const out = [], full = fitMatrix(s); // only a start close to each fold's own minimum
  for (let fold = 0; fold < 10; fold++) {
    const held = all(s).filter((p) => p % 10 === fold);
    const e = errors(s, fitMatrix(s, all(s).filter((p) => p % 10 !== fold), full), held);
    held.forEach((p, i) => (out[p] = e[i]));
  }
  return out;
}
