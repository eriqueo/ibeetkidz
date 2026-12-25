// The light on every RECORD button in the Workshop.
import type Phaser from "phaser";
import type { Box, PanelButton } from "./panel-chrome.ts";

const LAMP_OFF = 0x8c2a2a;
const LAMP_ON = 0xff3b30;

/** The record button's light: dark red when the mic is off, blinking bright red while
 *  it is on. A child who can't read STOP can still see that something is listening. */
export class RecordLamp {
  private readonly dot: Phaser.GameObjects.Arc;
  private blink?: Phaser.Tweens.Tween | undefined;

  constructor(private readonly scene: Phaser.Scene, button: PanelButton) {
    this.dot = scene.add.circle(0, 0, 10, LAMP_OFF).setStrokeStyle(4, 0x1a1210);
    button.container.add(this.dot);
  }

  place(button: Box): void {
    this.dot.setRadius(button.h * 0.2).setX(-button.w * 0.38);
  }

  setOn(on: boolean): void {
    if (on === !!this.blink) return;
    this.blink?.remove();
    this.blink = on
      ? this.scene.tweens.add({ targets: this.dot, scale: 1.25, duration: 400, yoyo: true, repeat: -1 })
      : undefined;
    this.dot.setScale(1).setFillStyle(on ? LAMP_ON : LAMP_OFF);
  }
}
