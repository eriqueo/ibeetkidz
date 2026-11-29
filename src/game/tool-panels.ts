// Barrel re-exporting Phaser tool panels split under src/game/panels/.
export {
  BaseToolPanel,
  FONT,
  INK,
  PANEL_BG,
  PANEL_EDGE,
  PanelButton,
  padImageHit,
  type ToolModel,
} from "./panels/panel-chrome.ts";
export { VoiceKeysToolPanel, VoiceToolPanel } from "./panels/voice-panels.ts";
export { PadsToolPanel } from "./panels/pads-panel.ts";
export { PercussionToolPanel } from "./panels/percussion-panel.ts";
export { MagicToolPanel } from "./panels/magic-panel.ts";
export { MelodyEditorPanel } from "./panels/melody-panel.ts";
