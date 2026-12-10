import { unpackCard, type CardPair } from "./card-codec.ts";
import alphaRamp from "./webp-alpha-ramp.webp?inline";

// A 74-byte lossless WebP with channel=x and alpha=y covers every input.
// Native WebP decode and canvas putImageData can round premultiplication
// differently. Read the browser's own result for each color/alpha pair.
export function alphaRampBlob(): Blob {
  const bytes = Uint8Array.from(atob(alphaRamp.split(",")[1]!), c => c.charCodeAt(0));
  return new Blob([bytes], { type: "image/webp" });
}

export function restorePage(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, image: CanvasImageSource, ramp: CanvasImageSource, pairs: CardPair[]): void {
  context.drawImage(ramp, 0, 0);
  const palette = context.getImageData(0, 0, 256, 256).data;
  context.clearRect(0, 0, 256, 256);
  context.drawImage(image, 0, 0);
  for (const pair of pairs) {
    const idle = context.getImageData(pair.idleX, pair.idleY, pair.width, pair.height);
    const pressed = context.getImageData(pair.pressedX, pair.pressedY, pair.width, pair.height);
    unpackCard(idle.data, pressed.data, pair);
    for (const pixels of [idle.data, pressed.data]) {
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3]!;
        if (alpha === 255) continue;
        const row = alpha * 256;
        for (let c = i; c < i + 3; c++) pixels[c] = palette[4 * (row + pixels[c]!)]!;
      }
    }
    context.putImageData(idle, pair.idleX, pair.idleY);
    context.putImageData(pressed, pair.pressedX, pair.pressedY);
  }
}
