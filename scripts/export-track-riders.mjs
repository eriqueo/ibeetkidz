#!/usr/bin/env node
/**
 * Export raw ChatGPT-generated Track rider masters into exact 120×120 RGBA
 * pixel-art sprites at `src/assets/sprites/track3/ride-<station>.png`.
 *
 * Rules enforced:
 *  - Exterior border flood-fill ONLY (never global color-keying, which eats
 *    holes into dark jackets/suits).
 *  - Crisp hard-alpha edges (no semi-transparent wash/halo).
 *  - Horizontally centered, top margin >= 8 px, bottom opaque row pinned to
 *    y = 119 so the car body cleanly occludes the bottom behind the rim/roof.
 *  - Mechanical checks on dimensions, corners, height, bottom contact, and
 *    interior enclosed transparent holes.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MASTERS = "/home/eric/800_agents/projects/ibeetkidz-workshop/scratch/art-masters";
const DEFAULT_OUT = path.join(ROOT, "src/assets/sprites/track3");
const ALL_STATIONS = ["drums", "mic", "keys", "magic", "guitar", "piano", "violin"];

const CANVAS = 120;
const MAX_W = 106;
const MAX_H = 110;
const WASH_ALPHA = 200;
const COLOR_TOL = 42;

function colorDist(data, idx, rgb) {
  const dr = data[idx] - rgb[0];
  const dg = data[idx + 1] - rgb[1];
  const db = data[idx + 2] - rgb[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function clearExteriorBackground(data, w, h) {
  const corners = [
    0,
    w - 1,
    (h - 1) * w,
    (h - 1) * w + (w - 1),
  ];
  const backdropSeeds = [];
  for (const c of corners) {
    const o = c * 4;
    if (data[o + 3] > 10) {
      backdropSeeds.push([data[o], data[o + 1], data[o + 2]]);
    }
  }
  const hasOpaqueCorner = backdropSeeds.length > 0;
  const isExteriorBg = (i) => {
    const o = i * 4;
    if (data[o + 3] < WASH_ALPHA) return true;
    if (!hasOpaqueCorner) return false;
    return backdropSeeds.some((rgb) => colorDist(data, o, rgb) <= COLOR_TOL);
  };

  const visited = new Uint8Array(w * h);
  const queue = [];
  const tryPush = (i) => {
    if (!visited[i] && isExteriorBg(i)) {
      visited[i] = 1;
      queue.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    tryPush(x);
    tryPush((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    tryPush(y * w);
    tryPush(y * w + (w - 1));
  }

  for (let qi = 0; qi < queue.length; qi++) {
    const i = queue[qi];
    const o = i * 4;
    data[o] = 0;
    data[o + 1] = 0;
    data[o + 2] = 0;
    data[o + 3] = 0;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) tryPush(i - 1);
    if (x < w - 1) tryPush(i + 1);
    if (y > 0) tryPush(i - w);
    if (y < h - 1) tryPush(i + w);
  }
}

function opaqueBbox(data, w, h, alphaThresh = 128) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] >= alphaThresh) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < x0) return null;
  return { x0, y0, x1, y1, bw: x1 - x0 + 1, bh: y1 - y0 + 1 };
}

function removeTinySpecks(data, w, h, maxSpeckSize = 3) {
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || data[start * 4 + 3] === 0) continue;
    const comp = [start];
    seen[start] = 1;
    for (let qi = 0; qi < comp.length; qi++) {
      const i = comp[qi];
      const x = i % w;
      const y = (i / w) | 0;
      const neighbors = [];
      if (x > 0) neighbors.push(i - 1);
      if (x < w - 1) neighbors.push(i + 1);
      if (y > 0) neighbors.push(i - w);
      if (y < h - 1) neighbors.push(i + w);
      for (const n of neighbors) {
        if (!seen[n] && data[n * 4 + 3] > 0) {
          seen[n] = 1;
          comp.push(n);
        }
      }
    }
    if (comp.length <= maxSpeckSize) {
      for (const i of comp) {
        const o = i * 4;
        data[o] = 0;
        data[o + 1] = 0;
        data[o + 2] = 0;
        data[o + 3] = 0;
      }
    }
  }
}

function validateCanvas(data, w, h, label) {
  if (w !== CANVAS || h !== CANVAS) {
    throw new Error(`${label}: expected ${CANVAS}x${CANVAS}, got ${w}x${h}`);
  }
  for (const [cx, cy] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) {
    const a = data[(cy * w + cx) * 4 + 3];
    if (a !== 0) throw new Error(`${label}: corner (${cx},${cy}) alpha=${a}, expected 0`);
  }
  const box = opaqueBbox(data, w, h, 21);
  if (!box) throw new Error(`${label}: completely transparent`);
  if (box.bh < 85) throw new Error(`${label}: paintedH=${box.bh} < 85`);
  if (box.bw > 112) throw new Error(`${label}: paintedW=${box.bw} > 112`);
  if (box.y1 !== h - 1) throw new Error(`${label}: bottom y1=${box.y1} !== ${h - 1}`);

  let bottomOpaque = 0;
  for (let x = 0; x < w; x++) {
    if (data[((h - 1) * w + x) * 4 + 3] > 20) bottomOpaque++;
  }
  if (bottomOpaque < 20) {
    throw new Error(`${label}: bottomOpaque=${bottomOpaque} < 20`);
  }

  // Count interior enclosed transparent holes via border flood-fill
  const ext = new Uint8Array(w * h);
  const q = [];
  const isClear = (i) => data[i * 4 + 3] <= 20;
  const push = (i) => {
    if (!ext[i] && isClear(i)) {
      ext[i] = 1;
      q.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + (w - 1));
  }
  for (let qi = 0; qi < q.length; qi++) {
    const i = q[qi];
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  // Group interior enclosed clear pixels into 4-connected components so a
  // single clean silhouette cutout (e.g. arm-to-microphone sky window) passes
  // while fragmented Swiss-cheese garment speckling fails.
  const seen = new Uint8Array(w * h);
  const holeComps = [];
  for (let start = 0; start < w * h; start++) {
    if (ext[start] || seen[start] || !isClear(start)) continue;
    const comp = [start];
    seen[start] = 1;
    for (let qi = 0; qi < comp.length; qi++) {
      const i = comp[qi];
      const x = i % w;
      const y = (i / w) | 0;
      if (x > 0 && !ext[i - 1] && !seen[i - 1] && isClear(i - 1)) {
        seen[i - 1] = 1;
        comp.push(i - 1);
      }
      if (x < w - 1 && !ext[i + 1] && !seen[i + 1] && isClear(i + 1)) {
        seen[i + 1] = 1;
        comp.push(i + 1);
      }
      if (y > 0 && !ext[i - w] && !seen[i - w] && isClear(i - w)) {
        seen[i - w] = 1;
        comp.push(i - w);
      }
      if (y < h - 1 && !ext[i + w] && !seen[i + w] && isClear(i + w)) {
        seen[i + w] = 1;
        comp.push(i + w);
      }
    }
    holeComps.push(comp.length);
  }
  const smallHoles = holeComps.filter((n) => n <= 25).reduce((a, b) => a + b, 0);
  if (holeComps.length > 4) {
    throw new Error(`${label}: interior hole components=${holeComps.length} > 4 (${JSON.stringify(holeComps)})`);
  }
  if (smallHoles > 20) {
    throw new Error(`${label}: small interior hole pixels=${smallHoles} > 20 (${JSON.stringify(holeComps)})`);
  }
  return { ...box, bottomOpaque, holes: smallHoles, holeComps };
}

async function exportStation(station, mastersDir, outDir) {
  const srcPath = path.join(mastersDir, `ride-${station}-raw.png`);
  const dstPath = path.join(outDir, `ride-${station}.png`);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing raw master: ${srcPath}`);
  }

  const { data: rawData, info } = await sharp(srcPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const work = Buffer.from(rawData);
  clearExteriorBackground(work, info.width, info.height);

  const box = opaqueBbox(work, info.width, info.height, 128);
  if (!box) throw new Error(`${station}: no opaque pixels after background removal`);

  const scale = Math.min(MAX_W / box.bw, MAX_H / box.bh);
  const scaledW = Math.max(1, Math.round(box.bw * scale));
  const scaledH = Math.max(1, Math.round(box.bh * scale));

  const cropped = await sharp(work, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .extract({ left: box.x0, top: box.y0, width: box.bw, height: box.bh })
    .resize(scaledW, scaledH, { kernel: "lanczos3", fit: "fill" })
    .raw()
    .toBuffer();

  // Hard alpha threshold + zero transparent RGB
  for (let i = 0; i < cropped.length; i += 4) {
    if (cropped[i + 3] >= 128) {
      cropped[i + 3] = 255;
    } else {
      cropped[i] = 0;
      cropped[i + 1] = 0;
      cropped[i + 2] = 0;
      cropped[i + 3] = 0;
    }
  }
  removeTinySpecks(cropped, scaledW, scaledH, 3);

  const post = opaqueBbox(cropped, scaledW, scaledH, 128);
  if (!post) throw new Error(`${station}: no pixels left after resize cleanup`);

  const canvas = Buffer.alloc(CANVAS * CANVAS * 4, 0);
  const dx = Math.round((CANVAS - post.bw) / 2) - post.x0;
  const dy = (CANVAS - 1) - post.y1;

  for (let y = post.y0; y <= post.y1; y++) {
    const ty = y + dy;
    if (ty < 0 || ty >= CANVAS) continue;
    for (let x = post.x0; x <= post.x1; x++) {
      const tx = x + dx;
      if (tx < 0 || tx >= CANVAS) continue;
      const si = (y * scaledW + x) * 4;
      if (cropped[si + 3] === 0) continue;
      const di = (ty * CANVAS + tx) * 4;
      canvas[di] = cropped[si];
      canvas[di + 1] = cropped[si + 1];
      canvas[di + 2] = cropped[si + 2];
      canvas[di + 3] = cropped[si + 3];
    }
  }

  const stats = validateCanvas(canvas, CANVAS, CANVAS, `ride-${station}.png`);
  await sharp(canvas, { raw: { width: CANVAS, height: CANVAS, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(dstPath);

  console.log(
    `OK ride-${station}.png  painted=${stats.bw}x${stats.bh}  bbox=(${stats.x0},${stats.y0})-(${stats.x1},${stats.y1})  bottom=${stats.bottomOpaque}px  smallHoles=${stats.holes}  comps=${JSON.stringify(stats.holeComps)}`,
  );
}

async function main() {
  const args = process.argv.slice(2);
  let mastersDir = DEFAULT_MASTERS;
  let outDir = DEFAULT_OUT;
  const stations = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--masters-dir" && args[i + 1]) {
      mastersDir = args[++i];
    } else if (args[i] === "--out-dir" && args[i + 1]) {
      outDir = args[++i];
    } else {
      stations.push(args[i]);
    }
  }
  const list = stations.length > 0 ? stations : ALL_STATIONS;
  for (const s of list) {
    await exportStation(s, mastersDir, outDir);
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
