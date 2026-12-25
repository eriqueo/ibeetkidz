import type { Page } from "@playwright/test";

/** Click the centre of a named live Phaser input object through the canvas. */
export async function tapNamedPhaserObject(page: Page, name: string): Promise<void> {
  const point = await namedPhaserPoint(page, name);
  await page.mouse.click(point.x, point.y);
}

/** A second tap this soon, on something new in the same place, is taken for the end of a
 *  double tap and ignored (`stray-tap.ts`). Wait as a child who meant it would. */
export const betweenTaps = (page: Page): Promise<void> => page.waitForTimeout(600);

/** Let the game draw. Phaser hit-tests against what its camera last drew, so a click on
 *  a panel that is open but not yet on screen, which no child could make, goes nowhere. */
export async function gameHasDrawn(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    const events = (window as any).__ibeetkidz_test__.getScene().game.events;
    events.once("postrender", () => events.once("postrender", () => resolve()));
  }));
}

export async function namedPhaserPoint(page: Page, name: string) {
  await gameHasDrawn(page);
  const point = await page.evaluate((objectName) => {
    const scene = (window as any).__ibeetkidz_test__.getScene();
    const find = (objects: any[]): any => {
      for (const object of objects) {
        if (object.name === objectName || object.getData?.("focusName") === objectName) return object;
        const nested = Array.isArray(object.list) ? find(object.list) : undefined;
        if (nested) return nested;
      }
      return undefined;
    };
    const obj = find(scene.children.getChildren());
    if (!obj?.input) return { error: `no interactive object named ${objectName}` };
    const hit = obj.input.hitArea;
    const localX = hit ? hit.x + hit.width / 2 - obj.displayOriginX : 0;
    const localY = hit ? hit.y + hit.height / 2 - obj.displayOriginY : 0;
    const world = obj.getWorldTransformMatrix().transformPoint(localX, localY);
    const canvas = document.querySelector("canvas")!.getBoundingClientRect();
    const game = scene.scale.gameSize;
    return {
      x: canvas.left + world.x * (canvas.width / game.width),
      y: canvas.top + world.y * (canvas.height / game.height),
    };
  }, name);
  if ("error" in point) throw new Error(point.error);
  return point;
}

/** Click a live Melody editor cell through the canvas. The bridge locates the
 *  production Game Object; Chromium still supplies the input that must survive
 *  every visible modal and hit target above it. */
export async function tapMelodyCell(
  page: Page,
  rowFromTop: number,
  step: number,
): Promise<void> {
  await page.waitForFunction(({ rowFromTop, step }) => {
    const scene = (window as any).__ibeetkidz_test__?.getScene();
    const panel = scene?.toolPanels?.["melody-editor"];
    const cell = panel?.cells?.[rowFromTop]?.[step];
    return Boolean(
      cell?.visible
      && cell?.input
      && cell.x > 0
      && cell.y > 0
      && panel.titleText?.text !== "Melody",
    );
  }, { rowFromTop, step });
  const point = await page.evaluate(({ rowFromTop, step }) => {
    const scene = (window as any).__ibeetkidz_test__.getScene();
    const cell = scene.toolPanels?.["melody-editor"]?.cells?.[rowFromTop]?.[step];
    if (!cell?.input) return { error: `missing Melody cell ${rowFromTop}:${step}` };
    (window as any).__ibeetkidz_melody_cell_tapped = false;
    cell.once("pointerdown", () => { (window as any).__ibeetkidz_melody_cell_tapped = true; });
    const hit = cell.input.hitArea;
    const localX = hit.x + hit.width / 2 - cell.displayOriginX;
    const localY = hit.y + hit.height / 2 - cell.displayOriginY;
    const world = cell.getWorldTransformMatrix().transformPoint(localX, localY);
    const canvas = document.querySelector("canvas")!.getBoundingClientRect();
    const game = scene.scale.gameSize;
    return {
      x: canvas.left + world.x * (canvas.width / game.width),
      y: canvas.top + world.y * (canvas.height / game.height),
    };
  }, { rowFromTop, step });
  if ("error" in point) throw new Error(point.error);
  await page.mouse.click(point.x, point.y);
  const tapped = await page.evaluate(() => (window as any).__ibeetkidz_melody_cell_tapped);
  if (!tapped) throw new Error(`Melody cell ${rowFromTop}:${step} did not receive the canvas tap`);
}

/** Capture only a named live Phaser input object's visible hit box. */
export async function screenshotNamedPhaserObject(page: Page, name: string) {
  const clip = await page.evaluate((objectName) => {
    const scene = (window as any).__ibeetkidz_test__.getScene();
    const find = (objects: any[]): any => {
      for (const object of objects) {
        if (object.name === objectName) return object;
        const nested = Array.isArray(object.list) ? find(object.list) : undefined;
        if (nested) return nested;
      }
      return undefined;
    };
    const obj = find(scene.children.getChildren());
    if (!obj?.input?.hitArea) return { error: `no interactive object named ${objectName}` };
    const hit = obj.input.hitArea;
    const ox = obj.displayOriginX ?? 0;
    const oy = obj.displayOriginY ?? 0;
    const matrix = obj.getWorldTransformMatrix();
    const corners = [
      matrix.transformPoint(hit.x - ox, hit.y - oy),
      matrix.transformPoint(hit.x + hit.width - ox, hit.y - oy),
      matrix.transformPoint(hit.x - ox, hit.y + hit.height - oy),
      matrix.transformPoint(hit.x + hit.width - ox, hit.y + hit.height - oy),
    ];
    const canvas = document.querySelector("canvas")!.getBoundingClientRect();
    const game = scene.scale.gameSize;
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const x0 = canvas.left + Math.min(...xs) * (canvas.width / game.width);
    const x1 = canvas.left + Math.max(...xs) * (canvas.width / game.width);
    const y0 = canvas.top + Math.min(...ys) * (canvas.height / game.height);
    const y1 = canvas.top + Math.max(...ys) * (canvas.height / game.height);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }, name);
  if ("error" in clip) throw new Error(clip.error);
  return page.screenshot({ clip });
}
