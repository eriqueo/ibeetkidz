import { expect, it } from "vitest";
import { bindHold, bindRelease } from "../../src/game/press.ts";

const finger = () => ({ isDown: true }) as Phaser.Input.Pointer;

function heldButton() {
  const listeners: [string, (pointer: Phaser.Input.Pointer) => void][] = [];
  const hit = {
    on: (event: string, fn: (pointer: Phaser.Input.Pointer) => void) => listeners.push([event, fn]),
    emit: (event: string, pointer: Phaser.Input.Pointer) =>
      listeners.forEach(([name, fn]) => name === event && fn(pointer)),
  };
  const heard: boolean[] = [];
  bindHold(hit as unknown as Phaser.Events.EventEmitter, (down) => heard.push(down));
  return { hit, heard };
}

it("a second finger neither ends nor restarts the first finger's hold", () => {
  const { hit, heard } = heldButton();
  const [first, second] = [finger(), finger()];
  hit.emit("pointerdown", first);
  hit.emit("pointerdown", second);
  hit.emit("pointerup", second);
  hit.emit("pointerout", second);
  expect(heard).toEqual([true]);
  hit.emit("pointerup", first);
  hit.emit("pointerout", first);
  expect(heard).toEqual([true, false]);
});

it("a press whose release never arrived does not lock the button", () => {
  const { hit, heard } = heldButton();
  const lost = finger();
  hit.emit("pointerdown", lost);
  (lost as { isDown: boolean }).isDown = false;
  hit.emit("pointerdown", finger());
  expect(heard).toEqual([true, true]);
});

it("a tap whose release never arrived does not deaden a release button", () => {
  const { hit } = heldButton();
  let fired = 0;
  bindRelease(hit as unknown as Phaser.Events.EventEmitter, () => fired++);
  const [lost, next, second] = [finger(), finger(), finger()];
  hit.emit("pointerdown", lost);
  hit.emit("pointerdown", second);
  hit.emit("pointerup", second);
  expect(fired).toBe(0);
  (lost as { isDown: boolean }).isDown = false;
  hit.emit("pointerdown", next);
  hit.emit("pointerup", next);
  expect(fired).toBe(1);
});
