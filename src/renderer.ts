import { CLIP_COLORS, HDR_MAX, logWindow, markLimits, negativeLimit, SCREEN_Y, type DisplayParams } from './display';
import { gridOrigin } from './format';
import { onScreen } from './gamut';
import type { ChannelKey } from './types';

/** WebGL's float canvas, which TypeScript doesn't know yet. */
type FloatCanvasGL = WebGL2RenderingContext & {
  readonly drawingBufferFormat: number;
  drawingBufferStorage(format: number, width: number, height: number): void;
};

const VERT = /* glsl */ `#version 300 es
void main() {
  // Full-screen triangle.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_img;   // RGBA32F, rows bottom-up
uniform sampler2D u_lut;   // 256x1 colormap
uniform vec2 u_size;       // image size in px
uniform vec2 u_offset;     // device px of the image's top-left corner on the canvas
uniform float u_scale;     // device px per image px
uniform float u_canvasH;
uniform float u_lo, u_hi;  // window, as values (lo may be 0 or negative)
uniform float u_logLo, u_logHi; // log and false color: the window in log2 (see logWindow)
uniform float u_under, u_over, u_negAt; // values below / above these are marked (see markLimits)
uniform int u_mode;        // 0 log, 1 linear, 2 false color
uniform int u_transfer;    // linear mode encoding: 0 sRGB, 1 x^(1/2.4), 2 x^(1/2.2), 3 none
uniform bool u_hdr;        // linear mode, float canvas: code values go on above 1, SDR white
uniform bool u_blackPoint; // linear mode: window low is black; else exposure only (v / hi)
uniform bool u_logY;       // log mode, RGB view: log2 of Y sets brightness, R:G:B kept
uniform int u_channel;     // 0 rgb, 1 r, 2 g, 3 b, 4 luminance, 5 alpha
uniform bool u_clip, u_isolate, u_bands;
// Highlight from the histogram: pixels where a channel it shows lies in the hovered values [x, y),
// any sign; x > y means off. R, G and B each have their own range (a RAW channel's own DN step).
uniform vec2 u_hover[4];     // Y, R, G, B
uniform bvec4 u_hoverOn;     // which of them the histogram shows
uniform bool u_hoverSites;   // the R, G, B curves count recorded photosites, not demosaiced values
uniform vec3 u_weights;
uniform mat3 u_toDisplay;  // RGB as stored → the canvas's linear RGB, Rec.709 or P3 (identity when it already is)
uniform vec3 u_screenY;    // luminance of the canvas's linear R, G and B

// Mosaic view of RAW sensor data: one value per photosite, shown in its own color.
uniform bool u_mosaic;
uniform highp usampler2D u_cfa; // R16UI raw integers, rows top-down
uniform sampler2D u_cell;       // RGBA32F per CFA cell: color index, black level, scale
uniform ivec2 u_period;

// RAW: what is drawn in place of clipped highlights, as camera RGB × WB, or 0 for the recorded values.
uniform sampler2D u_highlights; // RGB9_E5, rows bottom-up
uniform bool u_replace;
uniform mat3 u_fromCamera;      // to the RGB of u_img
uniform bool u_hideOver;        // don't mark values above the window

uniform vec3 c_under, c_over, c_nan, c_neg, c_gamut, c_hover;
// RGB view: a channel below 0 while Y >= 0 is a color outside the primaries (out of gamut), and
// only Y < 0 counts as negative. Off (camera RGB): any channel below 0 is below black.
uniform bool u_gamut;

uniform float u_gridOrigin; // log2 where bands start (see format.ts)

out vec4 outColor;

bool isSpecial(float x) { return (floatBitsToUint(x) & 0x7f800000u) == 0x7f800000u; }

// Linear light the canvas can take: up to SDR white, or as far as floats go.
float limit(float x) { return clamp(x, 0.0, u_hdr ? 1e30 : 1.0); }

float srgb(float x) {
  x = limit(x);
  return x <= 0.0031308 ? 12.92 * x : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}

// Position of a value in the window, for its color; < 0 below, > 1 above. Marks compare the value
// itself (u_under, u_over): a band's color stands for its center, which can lie outside the window
// when the value doesn't.
float windowT(float v) {
  if (u_mode == 1) return (v - u_lo) / (u_hi - u_lo);
  if (v <= 0.0) return -1.0;
  float ev = log2(v);
  if (u_mode == 2 && u_bands) ev = floor(ev - u_gridOrigin) + 0.5 + u_gridOrigin;
  return (ev - u_logLo) / (u_logHi - u_logLo);
}
bool isUnder(float v) { return v < u_under || (u_mode != 1 && v <= 0.0); }

bool inHover(int k, float v) { return v >= u_hover[k].x && v < u_hover[k].y; }

float encode(float x) {
  x = limit(x);
  if (u_transfer == 0) return srgb(x);
  if (u_transfer == 1) return pow(x, 1.0 / 2.4);
  if (u_transfer == 2) return pow(x, 1.0 / 2.2);
  return x;
}

// Display code value for a value at window position t. Linear mode shows an exposure (v / hi)
// unless the black point is on; log and false color show t itself.
float toDisplay(float v, float t) {
  if (u_mode != 1) return clamp(t, 0.0, 1.0);
  return encode(u_blackPoint ? t : v / u_hi);
}

float srgbDecode(float x) {
  return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4);
}

// CFA color at a photosite: 0 R, 1 G (either green), 2 B.
int siteColor(ivec2 p) {
  int c = min(int(texelFetch(u_cell, p % u_period, 0).r + 0.5), 3);
  return c == 3 ? 1 : c;
}

// The photosite a device pixel shows below 2 device px per photosite. Taking the one under it would
// alias with the CFA's period: near 1/2, 1/4, … zoom whole blocks of the screen land on a single
// color, and near 3/2 they lean to one. So the pattern is laid out in device pixels instead (d, from
// the image's corner), and each shows the nearest photosite of its color: one true value, not a mean.
ivec2 mosaicSite(vec2 ip, ivec2 d) {
  ivec2 p = ivec2(ip);
  int want = siteColor(d);
  ivec2 best = p;
  float bestDist = 1e9;
  // Two photosites each way reach every color of a Bayer or X-Trans pattern, also at the edges.
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 s = p + ivec2(x, y);
    if (s.x < 0 || s.y < 0 || s.x >= int(u_size.x) || s.y >= int(u_size.y) || siteColor(s) != want) continue;
    vec2 e = vec2(s) + 0.5 - ip;
    float dist = dot(e, e);
    if (dist < bestDist) { bestDist = dist; best = s; }
  }
  return best;
}

// What is drawn for the recorded RGB of texel tc: its clipped highlights rebuilt or white, if asked for.
vec3 withHighlights(ivec2 tc, vec3 rgb) {
  if (!u_replace) return rgb;
  vec3 drawn = texelFetch(u_highlights, tc, 0).rgb;
  return drawn.r + drawn.g + drawn.b > 0.0 ? u_fromCamera * drawn : rgb;
}

// Screen color of image pixel p (rows top-down).
vec3 shade(ivec2 p) {
  ivec2 tc = ivec2(p.x, int(u_size.y) - 1 - p.y);
  vec4 px, recorded;
  int site = -1;
  float siteValue = 0.0;
  if (u_mosaic) {
    vec4 cell = texelFetch(u_cell, p % u_period, 0);
    siteValue = (float(texelFetch(u_cfa, p, 0).r) - cell.g) * cell.b;
    site = siteColor(p);
    px = vec4(0.0, 0.0, 0.0, 1.0);
    px[site] = siteValue;
    if (u_channel >= 1 && u_channel <= 3 && site != u_channel - 1) {
      // A photosite of another color: there is no value for this channel here.
      return vec3(0.045);
    }
  } else {
    px = recorded = texelFetch(u_img, tc, 0);
    px.rgb = withHighlights(tc, px.rgb);
  }

  // The scalar that drives clipping, isolation and hover tests.
  float v;
  if (site >= 0) v = siteValue;
  else if (u_channel == 1) v = px.r;
  else if (u_channel == 2) v = px.g;
  else if (u_channel == 3) v = px.b;
  else if (u_channel == 5) v = px.a;
  else v = dot(px.rgb, u_weights);

  bool special = u_channel == 0 ? (isSpecial(px.r) || isSpecial(px.g) || isSpecial(px.b)) : isSpecial(v);
  // What the screen gets in the RGB view: the canvas's linear RGB, or the file's when that is the same.
  vec3 disp = u_toDisplay * px.rgb;
  // Marked negative or out of gamut: below 0, or below the window low when linear mode puts that
  // under 0 (the values between are then shown, not marked).
  bool negative, gamut = false;
  if (u_channel != 0) negative = v < u_negAt;
  else if (u_gamut) {
    negative = v < u_negAt;
    // False color shows Y only, so the gamut has no say there.
    gamut = !negative && u_mode != 2 && any(lessThan(disp, vec3(u_negAt)));
  } else negative = px.r < u_negAt || px.g < u_negAt || px.b < u_negAt;

  vec3 color;
  bool over, under;
  if (u_mode == 2 || u_channel != 0) {
    float t = windowT(v);
    under = isUnder(v);
    over = v > u_over;
    color = u_mode == 2 ? texture(u_lut, vec2((clamp(t, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).rgb
                        : vec3(toDisplay(v, t));
  } else if (u_mode == 0 && u_logY && site < 0) {
    // log2 of Y gives the code value a neutral of that Y would get. The screen RGB keeps its
    // linear-light ratios and is scaled so its own luminance matches, then sRGB encoding.
    // (Scaling by the screen RGB's Y, not v, keeps that true for camera RGB too.) Mosaic photosites
    // have no Y: main.ts shows the demosaiced image in this mode.
    vec3 rgb = disp;
    float t = windowT(v);
    float yd = dot(rgb, u_screenY);
    vec3 lin = v > 0.0 && yd > 0.0 ? rgb * (srgbDecode(clamp(t, 0.0, 1.0)) / yd) : vec3(0.0);
    under = isUnder(v);
    // Only the window decides over; colors too saturated for the screen at this brightness clip unmarked.
    over = v > u_over;
    color = vec3(srgb(lin.r), srgb(lin.g), srgb(lin.b));
  } else {
    // Only the RGB view is converted; values, single channels and Y stay in the file's RGB.
    vec3 rgb = disp;
    vec3 t = vec3(windowT(rgb.r), windowT(rgb.g), windowT(rgb.b));
    under = isUnder(rgb.r) && isUnder(rgb.g) && isUnder(rgb.b);
    over = any(greaterThan(rgb, vec3(u_over)));
    color = vec3(toDisplay(rgb.r, t.r), toDisplay(rgb.g, t.g), toDisplay(rgb.b, t.b));
  }

  vec3 mark = vec3(-1.0);
  if (special) mark = c_nan;  // shown even with Clipping off
  else if (u_clip) {
    if (negative) mark = c_neg;
    else if (over && !u_hideOver) mark = c_over;
    else if (under) mark = c_under;
    else if (gamut) mark = c_gamut;
  }
  if (mark.r >= 0.0) {
    // Striped in false color, so no colormap color passes for a mark: a dark 2 px line every
    // 8 device px. Mostly the mark's own color, so lone marked pixels at low zoom usually show it.
    if (u_mode == 2 && mod(floor((gl_FragCoord.x + gl_FragCoord.y) / 2.0), 4.0) < 1.0) mark *= 0.2;
    color = mark;
  }

  // On the HDR canvas values above the window are shown, so they aren't dimmed.
  if (u_isolate && ((over && !u_hdr) || under || special || negative)) {
    color = u_clip ? color * 0.35 : vec3(0.06);
  }

  if (u_hover[0].x <= u_hover[0].y) {
    // The channels the histogram counts, whatever the image view shows. Y and Rec.709 values are
    // the demosaiced image's also in the mosaic view.
    vec4 stored = site < 0 ? recorded : texelFetch(u_img, tc, 0);
    // They count what is drawn, except that photosites are counted as recorded.
    vec3 drawn = withHighlights(tc, stored.rgb);
    if (!u_hoverSites) stored.rgb = drawn;
    bool hit = u_hoverOn.x && inHover(0, dot(drawn, u_weights));
    if (site >= 0 && u_hoverSites) hit = hit || (u_hoverOn[site + 1] && inHover(site + 1, siteValue));
    else for (int k = 0; k < 3; k++) hit = hit || (u_hoverOn[k + 1] && inHover(k + 1, stored[k]));
    if (hit) color = c_hover;
    else color *= 0.4;
  }

  return color;
}

vec3 toLight(vec3 c) { return vec3(srgbDecode(c.r), srgbDecode(c.g), srgbDecode(c.b)); }

// Mosaic at 2 to 16 device px per photosite. At a fractional zoom some photosites would get a pixel
// more than others, and that beats with the CFA into colored tiles. So a pixel on the edge between
// photosites shows each by the area it covers, mixed in linear light; the rest show one photosite.
vec3 shadeEdges(vec2 ip) {
  vec2 corner = ip - 0.5 / u_scale;
  vec2 a = floor(corner);
  vec2 next = clamp((corner - a - 1.0) * u_scale + 1.0, 0.0, 1.0); // share of the photosites right / below
  ivec2 last = ivec2(u_size) - 1;
  vec3 light = vec3(0.0);
  float total = 0.0;
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    float share = (o.x == 1 ? next.x : 1.0 - next.x) * (o.y == 1 ? next.y : 1.0 - next.y);
    if (share < 0.002) continue;
    vec3 c = shade(clamp(ivec2(a) + o, ivec2(0), last));
    if (share > 0.998) return c;
    light += toLight(c) * share;
    total += share;
  }
  light /= total;
  return vec3(srgb(light.r), srgb(light.g), srgb(light.b));
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, u_canvasH - gl_FragCoord.y);
  vec2 ip = (frag - u_offset) / u_scale;

  if (ip.x < 0.0 || ip.y < 0.0 || ip.x >= u_size.x || ip.y >= u_size.y) {
    // Checkerboard outside the image so black pixels are distinguishable from "no image".
    vec2 c = floor(frag / 12.0);
    float k = mod(c.x + c.y, 2.0);
    outColor = vec4(vec3(0.11 + 0.025 * k), 1.0);
    return;
  }

  vec3 color;
  if (u_mosaic && u_scale < 2.0) color = shade(mosaicSite(ip, ivec2(frag - u_offset)));
  else if (u_mosaic && u_scale < 16.0) color = shadeEdges(ip);
  else color = shade(ivec2(ip));

  // Pixel grid when zoomed in far.
  if (u_scale >= 16.0) {
    vec2 f = fract(ip) * u_scale;
    if (f.x < 1.0 || f.y < 1.0) color = mix(min(color, 1.0), vec3(0.5), 0.25);
  }

  outColor = vec4(min(color, ${HDR_MAX}.0), 1.0);
}`;

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** GLSL matrices are column-major; ours are row-major. */
const columns = (m: number[]) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

const MODE = { log: 0, linear: 1, false: 2 } as const;
const TRANSFER = { srgb: 0, bt1886: 1, g22: 2, none: 3 } as const;
const CHANNEL = { rgb: 0, r: 1, g: 2, b: 3, l: 4, a: 5 } as const;

/** Values hovered on the histogram: the range [a, b) in each channel it shows. */
export type HoverRanges = Partial<Record<ChannelKey, [number, number]>>;

export interface ViewTransform {
  /** Device px per image px. */
  scale: number;
  /** Device px of the image's top-left corner. */
  offsetX: number;
  offsetY: number;
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private imgTex: WebGLTexture;
  private lutTex: WebGLTexture;
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private cfaTex: WebGLTexture;
  private cellTex: WebGLTexture;
  private highTex: WebGLTexture;
  /** What the highlight plane goes through to get to the image's RGB; null without a plane. */
  private fromCamera: number[] | null = null;
  private period: [number, number] = [0, 0];
  private size: [number, number] = [0, 0];
  readonly maxTextureSize: number;
  /** Whether this browser can give the canvas P3 primaries. */
  readonly canP3: boolean;
  /** Whether the canvas itself can hold half floats. If not, readFloat fetches them (Safari 27). */
  readonly floatCanvas: boolean;
  /** Whether HDR frames can be drawn at all. */
  readonly canFloat: boolean;
  /** Where HDR frames go without floatCanvas, a second buffer to turn them over in, and the memory they are read into. */
  private floatFrame: { targets: { fbo: WebGLFramebuffer; buffer: WebGLRenderbuffer }[]; width: number; height: number; pixels: Uint16Array<ArrayBuffer> } | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false });
    if (!gl) throw new Error('WebGL2 is not available in this browser');
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.canP3 = 'drawingBufferColorSpace' in gl;
    this.floatCanvas = 'drawingBufferStorage' in gl;
    this.canFloat = !!gl.getExtension('EXT_color_buffer_float');
    this.program = link(gl, VERT, FRAG);
    this.imgTex = makeTexture(gl);
    this.lutTex = makeTexture(gl, gl.LINEAR);
    this.cfaTex = makeTexture(gl);
    this.cellTex = makeTexture(gl);
    this.highTex = makeTexture(gl);
    this.setMosaic(null);
    this.setHighlights(null);
    gl.bindVertexArray(gl.createVertexArray());
  }

  private u(name: string) {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name)!;
  }

  /** What the textures hold. An array that is there already isn't uploaded again: RAW settings often leave some as they are. */
  private uploaded: { data?: Float32Array; dn?: Uint16Array; plane?: Uint32Array } = {};

  setImage(width: number, height: number, data: Float32Array) {
    if (data === this.uploaded.data) return;
    if (width > this.maxTextureSize || height > this.maxTextureSize) {
      throw new Error(`Image is ${width}×${height}, but this GPU's texture limit is ${this.maxTextureSize}px`);
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.imgTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    this.uploaded.data = data;
    this.size = [width, height];
  }

  /** Raw CFA integers (rows top-down) and the per-cell table, for the mosaic view. Null frees them. */
  setMosaic(m: { width: number; height: number; dn: Uint16Array; cellW: number; cellH: number; cell: Float32Array } | null) {
    const gl = this.gl;
    this.period = m ? [m.cellW, m.cellH] : [0, 0];
    // 1 × 1 placeholders, so the integer sampler always has a matching texture bound.
    m ??= { width: 1, height: 1, dn: new Uint16Array(1), cellW: 1, cellH: 1, cell: new Float32Array(4) };
    if (m.dn !== this.uploaded.dn) {
      gl.bindTexture(gl.TEXTURE_2D, this.cfaTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, m.width, m.height, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, m.dn);
      this.uploaded.dn = m.dn;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, m.cellW, m.cellH, 0, gl.RGBA, gl.FLOAT, m.cell);
  }

  /** What to draw in place of clipped highlights: see RawClipped. Null frees it. */
  setHighlights(h: { width: number; height: number; plane: Uint32Array; matrix: number[] | null } | null) {
    const gl = this.gl;
    this.fromCamera = h && (h.matrix ?? IDENTITY);
    h ??= { width: 1, height: 1, plane: new Uint32Array(1), matrix: null };
    if (h.plane === this.uploaded.plane) return;
    this.uploaded.plane = h.plane;
    gl.bindTexture(gl.TEXTURE_2D, this.highTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB9_E5, h.width, h.height, 0, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, h.plane);
  }

  get hasMosaic() {
    return this.period[0] > 0;
  }

  setLut(lut: Uint8Array) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
  }

  /** Gets the canvas or buffer for this frame ready: half floats for HDR, else the plain 8-bit canvas. */
  private setTarget(hdr: boolean, width: number, height: number) {
    const gl = this.gl;
    if (this.floatCanvas) {
      // Setting it clears the canvas, so only when it changes. Until HDR is used it is never touched.
      const canvas = gl as FloatCanvasGL, format = hdr ? gl.RGBA16F : gl.RGBA8;
      if (canvas.drawingBufferFormat !== format) canvas.drawingBufferStorage(format, width, height);
      return;
    }
    if (!hdr) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // A full-screen frame is tens of MB here and on the GPU.
      for (const { fbo, buffer } of this.floatFrame?.targets ?? []) {
        gl.deleteFramebuffer(fbo);
        gl.deleteRenderbuffer(buffer);
      }
      this.floatFrame = null;
      return;
    }
    const f = (this.floatFrame ??= {
      targets: [0, 1].map(() => ({ fbo: gl.createFramebuffer()!, buffer: gl.createRenderbuffer()! })),
      width: 0, height: 0, pixels: new Uint16Array(0),
    });
    if (f.width !== width || f.height !== height) {
      for (const { fbo, buffer } of f.targets) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA16F, width, height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, buffer);
      }
      Object.assign(f, { width, height, pixels: new Uint16Array(width * height * 4) });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.targets[0].fbo);
  }

  /** The HDR frame just drawn, as RGBA half floats with the top row first. Only without floatCanvas. */
  readFloat(): Uint16Array<ArrayBuffer> {
    const gl = this.gl, { targets: [drawn, turned], width, height, pixels } = this.floatFrame!;
    // WebGL's first row is the bottom one. Turned over here and not in the shader, where another
    // formula for the row would round differently, and pick other pixels than the SDR image does.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, turned.fbo);
    gl.blitFramebuffer(0, 0, width, height, 0, height, width, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, turned.fbo);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.HALF_FLOAT, pixels);
    return pixels;
  }

  render(
    view: ViewTransform,
    p: DisplayParams,
    hover: HoverRanges | null,
    weights: [number, number, number],
    mosaic = false,
    toDisplay: number[] | null = null,
    gamutMarks = false,
    /** The histogram's R, G, B are photosites as recorded (not demosaiced Rec.709 values). */
    hoverSites = false,
  ) {
    const gl = this.gl;
    const { width, height } = this.canvas;
    // Setting it clears the canvas, so only when it changes, and always right before drawing.
    // An HDR frame is only copied from here, and the canvas it goes to has the space (HdrOutput).
    const space = p.space === 'p3' && !p.hdr ? 'display-p3' : 'srgb';
    if (this.canP3 && gl.drawingBufferColorSpace !== space) gl.drawingBufferColorSpace = space;
    this.setTarget(p.hdr, width, height);
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imgTex);
    gl.uniform1i(this.u('u_img'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(this.u('u_lut'), 1);
    const useMosaic = mosaic && this.hasMosaic;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.cfaTex);
    gl.uniform1i(this.u('u_cfa'), 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.cellTex);
    gl.uniform1i(this.u('u_cell'), 3);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.highTex);
    gl.uniform1i(this.u('u_highlights'), 4);
    gl.uniform1i(this.u('u_replace'), this.fromCamera ? 1 : 0);
    gl.uniformMatrix3fv(this.u('u_fromCamera'), false, columns(this.fromCamera ?? IDENTITY));
    gl.uniform1i(this.u('u_hideOver'), p.hideOver ? 1 : 0);
    gl.uniform1i(this.u('u_mosaic'), useMosaic ? 1 : 0);
    gl.uniform2i(this.u('u_period'), Math.max(1, this.period[0]), Math.max(1, this.period[1]));

    gl.uniform2f(this.u('u_size'), this.size[0], this.size[1]);
    gl.uniform2f(this.u('u_offset'), view.offsetX, view.offsetY);
    gl.uniform1f(this.u('u_scale'), view.scale);
    gl.uniform1f(this.u('u_canvasH'), height);
    gl.uniform1i(this.u('u_hdr'), p.hdr ? 1 : 0);
    const [logLo, logHi] = logWindow(p);
    gl.uniform1f(this.u('u_lo'), p.lo);
    gl.uniform1f(this.u('u_hi'), p.hi);
    const [under, over] = markLimits(p);
    gl.uniform1f(this.u('u_under'), under);
    gl.uniform1f(this.u('u_over'), over);
    gl.uniform1f(this.u('u_negAt'), negativeLimit(p));
    gl.uniform1f(this.u('u_logLo'), logLo);
    gl.uniform1f(this.u('u_logHi'), Math.max(logHi, logLo + 1e-4));
    gl.uniform1i(this.u('u_mode'), MODE[p.mode]);
    gl.uniform1i(this.u('u_transfer'), TRANSFER[p.transfer]);
    gl.uniform1i(this.u('u_blackPoint'), p.blackPoint ? 1 : 0);
    gl.uniform1i(this.u('u_logY'), p.logOf === 'luminance' ? 1 : 0);
    gl.uniform1i(this.u('u_channel'), CHANNEL[p.channel]);
    gl.uniform1i(this.u('u_clip'), p.clip ? 1 : 0);
    gl.uniform1i(this.u('u_isolate'), p.isolate ? 1 : 0);
    gl.uniform1i(this.u('u_bands'), p.bands ? 1 : 0);
    gl.uniform1f(this.u('u_gridOrigin'), gridOrigin());
    // Channels not shown get an empty range; the first one says whether anything is hovered.
    const ranges = (['L', 'R', 'G', 'B'] as const).map((k) => hover?.[k]);
    gl.uniform2fv(this.u('u_hover'), ranges.flatMap((r) => r ?? (hover ? [0, 0] : [1, 0])));
    gl.uniform4iv(this.u('u_hoverOn'), ranges.map((r) => (r ? 1 : 0)));
    gl.uniform1i(this.u('u_hoverSites'), hoverSites ? 1 : 0);
    gl.uniform3f(this.u('u_weights'), weights[0], weights[1], weights[2]);
    gl.uniformMatrix3fv(this.u('u_toDisplay'), false, columns(toDisplay ?? IDENTITY));
    gl.uniform3fv(this.u('u_screenY'), SCREEN_Y[p.space]);
    // The marks are sRGB colors. The colormaps are too, but false color always gets an sRGB canvas.
    const mark = (k: keyof typeof CLIP_COLORS) => onScreen(CLIP_COLORS[k], p.space);
    gl.uniform3fv(this.u('c_under'), mark('under'));
    gl.uniform3fv(this.u('c_over'), mark('over'));
    gl.uniform3fv(this.u('c_nan'), mark('nan'));
    gl.uniform3fv(this.u('c_neg'), mark('negative'));
    gl.uniform3fv(this.u('c_gamut'), mark('gamut'));
    gl.uniform1i(this.u('u_gamut'), gamutMarks ? 1 : 0);
    gl.uniform3fv(this.u('c_hover'), mark('hover'));

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

function makeTexture(gl: WebGL2RenderingContext, filter: number = gl.NEAREST): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error');
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error');
  return p;
}
