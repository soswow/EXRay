import type { DecodedImage } from './types';

/** The longer side of a preview, in pixels: twice its size in the list. */
const SIZE = 128;
/** Share of the pixels that are darker than the preview's white. */
const WHITE = 0.97;

/**
 * A small 8-bit picture of an image, for the list of files: linear, with an exposure of its own, so
 * it doesn't depend on the window and display mode in use.
 */
export function previewPixels(img: Pick<DecodedImage, 'data' | 'width' | 'height' | 'displayMatrix' | 'lumaWeights'>) {
  const scale = Math.min(1, SIZE / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale)), height = Math.max(1, Math.round(img.height * scale));
  const { data, displayMatrix: m, lumaWeights: w } = img;
  const rgb = new Float32Array(width * height * 3), luma: number[] = [];
  /** Up to four samples a side for each pixel of the preview. */
  const at = (i: number, k: number, n: number, of: number) => Math.min(of - 1, Math.floor(((i + (k + 0.5) / 4) / n) * of));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let j = 0; j < 4; j++) {
        // The data starts with the bottom row.
        const row = (img.height - 1 - at(y, j, height, img.height)) * img.width;
        for (let i = 0; i < 4; i++) {
          const p = (row + at(x, i, width, img.width)) * 4;
          if (!Number.isFinite(data[p] + data[p + 1] + data[p + 2])) continue;
          for (let c = 0; c < 3; c++) sum[c] += data[p + c];
          n++;
        }
      }
      if (!n) continue;
      const [r, g, b] = sum.map((v) => v / n), o = (y * width + x) * 3;
      luma.push(r * w[0] + g * w[1] + b * w[2]);
      for (let c = 0; c < 3; c++) rgb[o + c] = m ? m[c * 3] * r + m[c * 3 + 1] * g + m[c * 3 + 2] * b : [r, g, b][c];
    }
  }
  luma.sort((a, b) => a - b);
  const white = luma[Math.min(luma.length - 1, Math.floor(luma.length * WHITE))];
  // With all of it at or below zero, any exposure will do.
  const gain = white > 0 ? 1 / white : 1;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) {
      const v = Math.min(1, Math.max(0, rgb[i * 3 + c] * gain));
      pixels[i * 4 + c] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
    }
    pixels[i * 4 + 3] = 255;
  }
  return { width, height, pixels };
}

export async function makePreview(img: DecodedImage): Promise<Blob> {
  const { width, height, pixels } = previewPixels(img);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0);
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
}
