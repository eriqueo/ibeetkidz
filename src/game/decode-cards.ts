import type { CardPair } from "./card-codec.ts";
import { alphaRampBlob, restorePage } from "./card-page.ts";

async function canvasPage(source: Blob | HTMLImageElement, pairs: CardPair[]): Promise<HTMLCanvasElement> {
  const image = source instanceof Blob ? new Image() : source;
  const url = source instanceof Blob ? URL.createObjectURL(source) : null;
  const ramp = new Image();
  const rampUrl = URL.createObjectURL(alphaRampBlob());
  try {
    ramp.src = rampUrl;
    await ramp.decode();
    if (url) {
      image.src = url;
      await image.decode();
    }
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Missing atlas 2D context");
    restorePage(context, image, ramp, pairs);
    return canvas;
  } finally {
    URL.revokeObjectURL(rampUrl);
    if (url) URL.revokeObjectURL(url);
  }
}

export async function decodeCards(source: Blob | HTMLImageElement, pairs: CardPair[], flip: boolean) {
  if (source instanceof Blob && typeof OffscreenCanvas !== "undefined" && typeof Worker !== "undefined") {
    let worker: Worker | undefined;
    try {
      worker = new Worker(new URL("./card-worker.ts", import.meta.url), { type: "module" });
      const bitmap = await new Promise<ImageBitmap | null>((resolve, reject) => {
        worker!.onmessage = event => resolve(event.data);
        worker!.onerror = reject;
        worker!.onmessageerror = reject;
        worker!.postMessage({ blob: source, pairs, flip });
      });
      if (bitmap) return bitmap;
    } catch {
      // Worker creation can be blocked by site policy. Restore the same pixels
      // through the canvas path used on browsers without OffscreenCanvas.
    } finally {
      worker?.terminate();
    }
  }
  return canvasPage(source, pairs);
}
