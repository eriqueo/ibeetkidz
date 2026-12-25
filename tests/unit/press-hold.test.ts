import { expect, it } from "vitest";
import { bindHold } from "../../src/game/press.ts";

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
