import { expect, test } from "@playwright/test";

// Compare the deploy artifact to the ordinary art-tool pages after the
// browser's own color conversion and premultiplication on each renderer path.
test("compact atlas pages restore the authored pixels in worker and canvas decoders", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.goto("/");
  // Keep the comparison same-origin in CI, including the worker's imports.
  // Serve the actual release files independently of Vite's dev transforms.
  await page.route("**/__atlas_release/assets/spritesheets/*", route => {
    const name = new URL(route.request().url()).pathname.split("/").pop()!;
    return route.fulfill({ path: "dist-gh/assets/spritesheets/" + name });
  });
  const result = await page.evaluate(async (releaseBase) => {
    const modulePath = "/src/game/decode-cards.ts";
    const { decodeCards } = await import(modulePath);
    const sheets = "assets/spritesheets/";
    const release = new URL(sheets, releaseBase);
    const deployed = await (await fetch(new URL("ui-atlas.json", release))).json();
    const original = await (await fetch("/" + sheets + "ui-atlas.json")).json();
    let checked = 0;
    for (const [index, texture] of deployed.textures.entries()) {
      if (!texture.derivedCards) continue;
      const [source, wire] = await Promise.all([
        fetch("/" + sheets + original.textures[index].image).then(r => r.blob()),
        fetch(new URL(texture.image, release)).then(r => r.blob()),
      ]);
      const context = document.createElement("canvas");
      context.width = texture.size.w;
      context.height = texture.size.h;
      const ctx = context.getContext("2d", { willReadFrequently: true })!;
      const read = (image: CanvasImageSource, flip = false) => {
        ctx.resetTransform();
        ctx.clearRect(0, 0, context.width, context.height);
        if (flip) ctx.setTransform(1, 0, 0, -1, 0, context.height);
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, context.width, context.height).data;
      };
      const reference = new Image();
      const sourceUrl = URL.createObjectURL(source);
      reference.src = sourceUrl;
      await reference.decode();
      for (const worker of [true, false]) {
        const expected = read(reference, worker);
        const WorkerClass = window.Worker;
        if (!worker) Object.defineProperty(window, "Worker", { configurable: true, value: undefined });
        try {
          const actualImage = await decodeCards(wire, texture.derivedCards, worker);
          if (worker !== (actualImage instanceof ImageBitmap)) throw new Error("Unexpected decoder path");
          const actual = read(actualImage);
          if (actualImage instanceof ImageBitmap) actualImage.close();
          const mismatch = expected.findIndex((value, i) => value !== actual[i]);
          if (mismatch >= 0) throw new Error(`${texture.image} worker=${worker} differs at byte ${mismatch}: ${expected[mismatch]} vs ${actual[mismatch]}`);
        } finally {
          Object.defineProperty(window, "Worker", { configurable: true, value: WorkerClass });
        }
      }
      URL.revokeObjectURL(sourceUrl);
      context.width = context.height = 0;
      checked += texture.derivedCards.length;
    }
    return checked;
  }, new URL("/__atlas_release/", info.project.use.baseURL as string).href);
  expect(result).toBeGreaterThan(0);
});
