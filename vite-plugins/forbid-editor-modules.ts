import type { Plugin } from "vite";

const EDITOR_DIR = "/src/editor/";

/** Return whether a Rollup module ID points under `src/editor/`. */
export function isEditorModuleId(id: string): boolean {
  const cleanId = id.split("?", 1)[0] ?? id;
  return cleanId.replace(/\\/g, "/").includes(EDITOR_DIR);
}

/**
 * Fail production builds if any `src/editor/` module enters the Rollup graph or
 * output chunks, closing the gap where files without the string marker leaked.
 */
export function forbidEditorModules(): Plugin {
  return {
    name: "ibeetkidz-forbid-editor-modules",
    apply: "build",
    load(id) {
      if (isEditorModuleId(id)) {
        this.error(`Production build must not load editor module: ${id}`);
      }
      return null;
    },
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk") continue;
        for (const id of Object.keys(item.modules)) {
          if (isEditorModuleId(id)) {
            this.error(`Production chunk "${item.fileName}" bundled editor module: ${id}`);
          }
        }
      }
    },
  };
}
