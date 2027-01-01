/**
 * Camera matrices to linear Rec.709, calculated from published sensor sensitivities for one light
 * each. scripts/fit-cameras.mjs makes the table; here a camera and a light are looked up in it.
 */
import table from './camera-fits.json';
import type { LightChoice, LightId, RawFit } from './types';

interface LightFit {
  /** White-balanced camera RGB → linear Rec.709, row-major 3×3. Each row adds up to 1. */
  matrix: number[];
  /** The white balance the sensitivities predict for this light: R and B gains, relative to G. */
  wb?: number[];
  /** CIEDE2000 on patches the fit hasn't seen. */
  mean: number;
  p95: number;
}
interface Camera {
  make: string;
  model: string;
  creator: string;
  laboratory: string | null;
  date: string;
  fits: Record<LightId, LightFit>;
}
/** A camera of the table, and how the file's name led to it when it has another one. */
export interface CameraMatch {
  camera: Camera;
  alias: string | null;
}

const cameras = table.cameras as unknown as Camera[];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The table's entry for a camera, or null. Names must be equal, apart from upper and lower case:
 * directly, or through the aliases of rawtoaces-data. `names` are [make, model] pairs for the same
 * camera, tried in order: the file's own name, then LibRaw's normalized one, which stands for the
 * names of other regions ("EOS Kiss X5" is "EOS 600D").
 */
export function matchCamera(names: [make: string, model: string][]): CameraMatch | null {
  const find = (make: string, model: string) => cameras.find((c) => same(c.make, make) && same(c.model, model));
  for (const [given, model] of names) {
    const make = Object.entries(table.aliases.makes).find(([from]) => same(from, given))?.[1] ?? given;
    const camera = find(make, model);
    if (camera) return { camera, alias: null };
    const alias = table.aliases.models.find((a) => same(a.make, make) && same(a.model, model));
    const other = alias && find(alias.to[0], alias.to[1]);
    if (other) return { camera: other, alias: alias.comment };
  }
  return null;
}

/** How far a camera's predicted white balance for each light is from `wb` (R, G, B gains), in stops of R and B, nearest first. */
export function rankLights({ fits }: Camera, wb: number[]): { light: LightId; stops: [number, number] }[] {
  return (Object.keys(fits) as LightId[])
    .flatMap((light) => {
      const p = fits[light].wb;
      return p ? [{ light, stops: [Math.log2((p[0] * wb[1]) / wb[0]), Math.log2((p[1] * wb[1]) / wb[2])] as [number, number] }] : [];
    })
    .sort((a, b) => Math.hypot(...a.stops) - Math.hypot(...b.stops));
}

/**
 * The fit for a picked light, or for the likeliest one. `asShot` is null when the file has no white
 * balance of its own. With `odd`, it has one that suits no light, so there is nothing to guess from.
 *
 * A picked light sets the white balance too, as in rawtoaces: the matrix was fitted to camera RGB
 * balanced for its light. Auto keeps the file's, which its guess comes from, and so does a picked
 * light with `keepWb`, or when the sensitivities can't predict one.
 */
export function resolveFit({ camera, alias }: CameraMatch, choice: LightChoice, asShot: number[] | null, keepWb = false, odd = false): RawFit {
  const guess = asShot && !odd ? rankLights(camera, asShot)[0] : undefined;
  const auto: RawFit['auto'] = guess
    ? { ...guess, why: null }
    : { light: 'D65', stops: null, why: !asShot ? 'no as-shot balance' : odd ? 'unusual balance' : 'lost ratios' };
  const light = choice === 'auto' ? auto.light : choice;
  const { matrix, wb, mean, p95 } = camera.fits[light];
  return {
    light,
    auto,
    matrix,
    wb: wb ? [wb[0], wb[1]] : null,
    asShot: asShot && [asShot[0] / asShot[1], asShot[2] / asShot[1]],
    balance: choice !== 'auto' && wb && !(keepWb && asShot) ? 'light' : 'file',
    mean,
    p95,
    patches: table.patches,
    camera: `${camera.make} ${camera.model}`,
    alias,
    creator: camera.creator,
    laboratory: camera.laboratory,
    date: camera.date,
  };
}
