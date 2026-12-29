import type { ScreenSpace } from './display';
import type { Renderer } from './renderer';

/**
 * Shows what the WebGL renderer drew on a WebGPU canvas that can go above SDR white. WebGL has no
 * HDR output of its own (`drawingBufferToneMapping` is behind a flag in Chrome 159 and missing in
 * Safari 27), so the shader draws to half floats and this only passes them on, unchanged.
 *
 * The canvas is `rgba16float` with `toneMapping: extended`. Its values are encoded like those of
 * any sRGB or Display P3 canvas, with the curve continued above 1 (WebGPU, "Color Spaces and
 * Encoding", which refers to CSS Color 4). So 1 is SDR white, and everything up to it looks the
 * same as on the 8-bit canvas.
 */
export class HdrOutput {
  private readonly context: GPUCanvasContext;
  private space: ScreenSpace | null = null;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly device: GPUDevice,
    private readonly fail: (why: string) => void,
  ) {
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error("this browser couldn't open a WebGPU canvas");
    this.context = context;
    this.configure('srgb');
  }

  /**
   * Opens the output, or throws an Error that says what is missing. `onFail` is called if it stops
   * working later: the GPU was reset, or refused a command.
   */
  static async open(canvas: HTMLCanvasElement, onFail: (why: string) => void): Promise<HdrOutput> {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error("this browser doesn't offer WebGPU here");
    const maxTextureDimension2D = adapter.limits.maxTextureDimension2D;
    const device = await adapter.requestDevice({ requiredLimits: { maxTextureDimension2D } });
    let failed = false;
    const fail = (why: string) => {
      if (failed) return;
      failed = true;
      device.destroy();
      onFail(why);
    };
    device.lost.then(({ reason, message }) => reason !== 'destroyed' && fail(message || 'the GPU was reset'));
    device.onuncapturederror = (e) => fail(e.error.message);
    try {
      const out = new HdrOutput(canvas, device, fail);
      // Browsers without extended tone mapping leave the member out.
      if (out.context.getConfiguration?.()?.toneMapping?.mode !== 'extended') {
        throw new Error("this browser's WebGPU can't draw brighter than SDR white");
      }
      return out;
    } catch (error) {
      failed = true;
      device.destroy();
      throw error;
    }
  }

  private configure(space: ScreenSpace) {
    if (space === this.space) return;
    this.context.configure({
      device: this.device,
      format: 'rgba16float',
      colorSpace: space === 'p3' ? 'display-p3' : 'srgb',
      toneMapping: { mode: 'extended' },
      alphaMode: 'opaque',
      // COPY_SRC is for reading the pixels back in tests.
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
    });
    this.space = space;
  }

  /** Shows the frame the renderer has just drawn. Has to run in the same task, before WebGL's canvas is presented. */
  present(renderer: Renderer, space: ScreenSpace) {
    try {
      this.copyFrame(renderer, space);
    } catch (error) {
      // Canvas and copy operations can throw before WebGPU reports a device error.
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private copyFrame(renderer: Renderer, space: ScreenSpace) {
    const { width, height } = renderer.canvas;
    if (!width || !height) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.configure(space);
    const texture = this.context.getCurrentTexture(), queue = this.device.queue;
    if (renderer.floatCanvas) {
      // sRGB on both sides, so the numbers are copied as they are, also when they are P3. (Chrome 156
      // converts P3 frames from sRGB once more if WebGL's canvas was changed from sRGB to P3.)
      queue.copyExternalImageToTexture({ source: renderer.canvas }, { texture, colorSpace: 'srgb' }, [width, height]);
    } else {
      queue.writeTexture({ texture }, renderer.readFloat(), { bytesPerRow: width * 8 }, [width, height]);
    }
  }
}
