// node summarize.mjs captures.jsonl.gz OUTPUT_DIR
import assert from "node:assert/strict";
import { log } from "node:console";
import { argv } from "node:process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const [input, output] = argv.slice(2);
const records = gunzipSync(readFileSync(input)).toString().trim().split("\n").map(line => JSON.parse(line));
const stages = ["base", "rect", "z9", "cards", "scenery", "bounded"];
const journeys = ["workshop", "track", "yard", "export"];
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const dataset = (stage, journey, visit) => records.filter(r =>
  r.label.startsWith(stage + "-") && r.journey === journey && r.visit === visit,
);
const write = (name, columns, rows) => writeFileSync(join(output, name),
  [columns, ...rows].map(row => row.join(",")).join("\n") + "\n");

const scores = [];
for (const stage of stages) {
  for (const journey of journeys) for (const visit of ["cold", "warm"]) {
    const runs = dataset(stage, journey, visit);
    assert.deepEqual(runs.map(r => r.label).sort(), [1, 2, 3, 4, 5].map(i => stage + "-" + i));
    for (const r of runs) assert.equal(r.hits.reduce((n, h) => n + h.up + h.down, 0), r.total);
    const bytes = runs.map(r => r.total);
    scores.push([stage, journey, visit, runs.length, median(runs.map(r => r.hits.length)),
      Math.min(...bytes), median(bytes), Math.max(...bytes)]);
  }
}
write("workflows.csv", ["stage", "workflow", "visit", "runs", "median_requests", "min_bytes", "median_bytes", "max_bytes"], scores);

const blocks = [1, 2, 3, 4, 5].map(i => {
  const total = stage => records.filter(r => r.label === stage + "-" + i).reduce((sum, r) => sum + r.total, 0);
  const original = total("base");
  const final = total("bounded");
  return [i, original, final, original - final, (100 * (1 - final / original)).toFixed(5)];
});
write("paired-runs.csv", ["block", "original_bytes", "final_bytes", "saved_bytes", "reduction_pct"], blocks);

function category(name) {
  if (/spritesheets\/ui-atlas-\d+\./.test(name)) return "UI atlas pages";
  if (/\/.*(?:scene-clean|workshop-interior-clean)/.test(name)) return "Scene backdrops";
  if (name.startsWith("assets/car-open-")) return "Workshop open cars and front layers";
  if (name.includes("spritesheets/")) return "Other sprite sheets and atlas manifests";
  if (name.endsWith(".woff2")) return "Fonts";
  if (name.endsWith(".js")) return "JavaScript and workers";
  if (!name.startsWith("assets/") && /\.(?:ico|png)$/.test(name)) return "App icons";
  if (/\.(?:png|webp)$/.test(name)) return "Track scenery and ride art";
  return "HTML CSS and metadata";
}

const resources = new Map();
for (const stage of stages) {
  const runs = dataset(stage, "track", "cold");
  const mid = median(runs.map(r => r.total));
  const sample = runs.find(r => r.total === mid);
  for (const h of sample.hits) {
    const name = h.name.replace(/-[A-Za-z0-9_-]{8}(?=\.[^.]+$)/, "");
    const values = resources.get(name) ?? {};
    const row = values[stage] ?? { count: 0, up: 0, down: 0 };
    row.count++;
    row.up += h.up;
    row.down += h.down;
    values[stage] = row;
    resources.set(name, values);
  }
}
const resourceRows = [...resources].map(([name, values]) => [
  name, category(name), ...stages.flatMap(stage => {
    const r = values[stage] ?? { count: 0, up: 0, down: 0 };
    return [r.count, r.up, r.down, r.up + r.down];
  }),
]);
resourceRows.sort((a, b) => b[9] - a[9] || String(a[0]).localeCompare(String(b[0])));
write("resources.csv", ["resource", "group", ...stages.flatMap(s => ["requests", "up", "down", "total"].map(k => s + "_" + k))], resourceRows);
for (const stage of stages) {
  const cells = scores.filter(r => r[0] === stage);
  log(stage, "equally weighted bytes per visit", cells.reduce((n, r) => n + r[6], 0) / cells.length);
}
