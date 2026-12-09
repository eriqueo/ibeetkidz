import { alphaRampBlob, restorePage } from "./card-page.ts";
import type { CardPair } from "./card-codec.ts";

self.onmessage = async (event: MessageEvent<{ blob: Blob; pairs: CardPair[]; flip: boolean }>) => {
  try {
    const { blob, pairs, flip } = event.data;
    const [image, ramp] = await Promise.all([createImageBitmap(blob), createImageBitmap(alphaRampBlob())]);
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Missing 2D context");
    restorePage(context, image, ramp, pairs);
    ramp.close();
    image.close();
    const bitmap = await createImageBitmap(canvas, {
      imageOrientation: flip ? "flipY" : "none", premultiplyAlpha: "premultiply",
    });
    self.postMessage(bitmap, { transfer: [bitmap] });
  } catch {
    // Older browsers may offer workers without worker-side 2D or bitmap decode.
    self.postMessage(null);
  }
};
