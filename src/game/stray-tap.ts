// Small children tap twice. The first tap can swap what is under the finger (a new
// screen, a closed panel, a drum lane sliding up), and the second one then presses
// something the child never chose. This decides which presses are that second tap.
// Phaser-free so it can be tested on its own; `stray-tap-guard.ts` feeds it.

/** A repeat press this soon and this near belongs to the tap before it. */
export const REPEAT_MS = 500;
export const REPEAT_CSS_PX = 60;

export interface Press {
  /** When the finger landed (`event.timeStamp`), not when the page got round to it. */
  readonly time: number;
  readonly x: number;
  readonly y: number;
}

/** A control keeps its identity through a new label (RECORD, STOP), and through a redraw
 *  that replaces the object but not its name. */
export interface Control {
  readonly target: object;
  readonly name: string;
}

/** The control under a point, or null where there is none. */
export type ControlAt = (x: number, y: number) => Control | null;

function isSame(a: Control, b: Control | null): boolean {
  return !!b && (a.target === b.target || (a.name !== "" && a.name === b.name));
}

export class StrayTapFilter {
  private last: (Press & { readonly control: Control | null }) | null = null;

  /** Is this press aimed at something that is no longer there? Remembers it either way. */
  isStray(press: Press, controlAt: ControlAt): boolean {
    const { last } = this;
    if (
      last?.control
      && press.time - last.time < REPEAT_MS
      && Math.hypot(press.x - last.x, press.y - last.y) < REPEAT_CSS_PX
      && !isSame(last.control, controlAt(last.x, last.y))
    ) {
      // Mashing stays harmless until the child pauses.
      this.last = { ...last, time: press.time };
      return true;
    }
    this.last = { time: press.time, x: press.x, y: press.y, control: controlAt(press.x, press.y) };
    return false;
  }
}
