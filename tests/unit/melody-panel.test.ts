import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;

  class Emitter {
    readonly listeners = new Map<string, Handler[]>();
    on(event: string, fn: Handler): this {
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
      return this;
    }
    off(event: string, fn: Handler): this {
      const list = this.listeners.get(event);
      if (list) this.listeners.set(event, list.filter((f) => f !== fn));
      return this;
    }
    emit(event: string, ...args: unknown[]): boolean {
      for (const fn of [...(this.listeners.get(event) ?? [])]) fn(...args);
      return true;
    }
    removeAllListeners(): this {
      this.listeners.clear();
      return this;
    }
  }

  class DisplayObj extends Emitter {
    x = 0;
    y = 0;
    width = 10;
    height = 10;
    scaleX = 1;
    scaleY = 1;
    displayWidth = 10;
    displayHeight = 10;
    rotation = 0;
    visible = true;
    input = { cursor: "", hitArea: undefined as unknown };
    readonly data = new Map<string, unknown>();
    text = "";

    setPosition(x: number, y = x): this { this.x = x; this.y = y; return this; }
    setSize(w: number, h: number): this { this.width = w; this.height = h; return this; }
    setScale(sx: number, sy = sx): this { this.scaleX = sx; this.scaleY = sy; return this; }
    setDisplaySize(w: number, h: number): this { this.displayWidth = w; this.displayHeight = h; return this; }
    setDisplayOrigin(): this { return this; }
    setOrigin(): this { return this; }
    setStroke(): this { return this; }
    setStrokeStyle(): this { return this; }
    setFillStyle(): this { return this; }
    setColor(): this { return this; }
    setFontSize(): this { return this; }
    setWordWrapWidth(): this { return this; }
    setText(t: string): this { this.text = t; return this; }
    setTint(): this { return this; }
    setFrame(): this { return this; }
    setCrop(): this { return this; }
    setRotation(r: number): this { this.rotation = r; return this; }
    setDepth(): this { return this; }
    setAlpha(): this { return this; }
    setVisible(v: boolean): this { this.visible = v; return this; }
    setName(): this { return this; }
    setData(k: string, v: unknown): this { this.data.set(k, v); return this; }
    setInteractive(): this { return this; }
    disableInteractive(): this { return this; }
    destroy(): void {}
  }

  class Container extends DisplayObj {
    children: DisplayObj[] = [];
    constructor(public scene: unknown, x = 0, y = 0, items: DisplayObj[] = []) {
      super();
      this.x = x;
      this.y = y;
      this.children.push(...items);
    }
    add(item: DisplayObj | DisplayObj[]): this {
      if (Array.isArray(item)) this.children.push(...item);
      else this.children.push(item);
      return this;
    }
    addAt(item: DisplayObj | DisplayObj[]): this {
      return this.add(item);
    }
    bringToTop(): this { return this; }
  }

  class Rect {
    constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
    setTo(x: number, y: number, w: number, h: number): this {
      this.x = x; this.y = y; this.width = w; this.height = h; return this;
    }
    static Contains(): boolean { return true; }
  }

  return { Emitter, DisplayObj, Container, Rect };
});

vi.mock("phaser", () => ({
  default: {
    Events: { EventEmitter: h.Emitter },
    GameObjects: { Container: h.Container },
    Geom: { Rectangle: h.Rect },
    Math: { Clamp: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)) },
  },
  Events: { EventEmitter: h.Emitter },
  GameObjects: { Container: h.Container },
  Geom: { Rectangle: h.Rect },
}));

const { MelodyEditorPanel } = await import("../../src/game/panels/melody-panel.ts");
const { EventBus } = await import("../../src/game/EventBus.ts");

function makeFakeScene() {
  const input = new h.Emitter();
  return {
    input,
    scale: { gameSize: { width: 1280, height: 720 } },
    cameras: { main: {} },
    textures: { exists: () => false },
    tweens: { add: () => ({ remove() {} }) },
    add: {
      existing: () => undefined,
      rectangle: () => new h.DisplayObj(),
      image: () => new h.DisplayObj(),
      text: () => new h.DisplayObj(),
      container: (_x: number, _y: number, kids: unknown[]) =>
        new h.Container(null, 0, 0, kids as InstanceType<typeof h.DisplayObj>[]),
    },
  };
}

function pointerAt(y: number) {
  return { positionToCamera: () => ({ x: 0, y }) };
}

describe("MelodyEditorPanel vertical drag lifecycle", () => {
  it("detaches scene.input listeners on pointerupoutside, gameout, hide, and destroy", () => {
    const scene = makeFakeScene();
    const panel = new MelodyEditorPanel(scene as never);
    panel.layout(1280, 720);

    const knob = (panel as unknown as { knobWobble: InstanceType<typeof h.DisplayObj> }).knobWobble;
    const wobbles: number[] = [];
    const onWobble = (v: unknown) => wobbles.push(v as number);
    EventBus.on("tool-lane-wobble", onWobble);

    try {
      // 1. Off-canvas release (pointerupoutside) must stop dragging and clear scene listeners.
      knob.emit("pointerdown", pointerAt(500));
      expect(scene.input.listeners.get("pointermove")?.length ?? 0).toBe(1);
      scene.input.emit("pointermove", pointerAt(460));
      expect(wobbles).toHaveLength(1);
      scene.input.emit("pointerupoutside", pointerAt(460));
      expect(scene.input.listeners.get("pointermove")?.length ?? 0).toBe(0);
      expect(scene.input.listeners.get("pointerupoutside")?.length ?? 0).toBe(0);
      expect(scene.input.listeners.get("gameout")?.length ?? 0).toBe(0);
      scene.input.emit("pointermove", pointerAt(380));
      expect(wobbles).toHaveLength(1);

      // 2. Window focus/cursor exit (gameout) cleans up listeners.
      knob.emit("pointerdown", pointerAt(500));
      scene.input.emit("gameout");
      expect(scene.input.listeners.get("pointermove")?.length ?? 0).toBe(0);

      // 3. Hiding the panel (setVisible(false)) aborts active drags without playing release preview.
      knob.emit("pointerdown", pointerAt(500));
      panel.setVisible(false);
      expect(scene.input.listeners.get("pointermove")?.length ?? 0).toBe(0);

      // 4. Destroying the panel aborts active drags cleanly.
      knob.emit("pointerdown", pointerAt(500));
      panel.destroy();
      expect(scene.input.listeners.get("pointermove")?.length ?? 0).toBe(0);
    } finally {
      EventBus.off("tool-lane-wobble", onWobble);
    }
  });
});
