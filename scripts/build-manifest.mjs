import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';

async function readRoutingFile(url) {
  try { return await readFile(url); }
  catch { return brotliDecompressSync(await readFile(new URL(`${url.pathname}.br`, url))); }
}

const files = [
  'regions/chubu-region.rcg',
  'regions/setouchi-corridor.rcg',
  'regions/chugoku-region.rcg',
  'regions/hokkaido.rcg',
  'regions/kansai-region.rcg',
  'regions/kanto-region.rcg',
  'regions/kyushu.rcg',
  'regions/shikoku.rcg',
  'regions/tohoku-region.rcg',
  'overview.rcg',
];
const coverageBbox = {
  'chubu-region': [135.7, 35.0, 139.1, 38.1],
  'chugoku-region': [130.6, 33.3, 134.7, 35.7],
  hokkaido: [139.0, 41.3, 146.0, 46.0],
  'kansai-region': [134.0, 33.3, 136.9, 36.1],
  // Geofabrik's Kanto extract does not include Yamanashi. Keep the western
  // bound conservative so Tokyo–Fuji/Kofu routes select the overview graph.
  'kanto-region': [138.8, 34.5, 141.5, 37.2],
  kyushu: [129.0, 30.8, 132.3, 34.1],
  shikoku: [132.0, 32.6, 134.9, 34.7],
  // Cross-region island routes such as Shimanami and Tobishima need roads
  // from both the Chugoku and Shikoku extracts in one connected graph.
  'setouchi-corridor': [132.3, 33.7, 134.7, 34.8],
  'tohoku-region': [139.0, 36.8, 142.3, 41.7],
};

const tiles = [];
for (const url of files) {
  const bytes = await readRoutingFile(new URL(`../public/data/${url}`, import.meta.url));
  const restrictionsPath = url === 'overview.rcg' ? 'overview-restrictions.json' : url.replace(/\.rcg$/, '-restrictions.json');
  const shapePath = url.replace(/\.rcg$/, '.rcs');
  const restrictions = await readFile(new URL(`../public/data/${restrictionsPath}`, import.meta.url));
  const shapes = await readRoutingFile(new URL(`../public/data/${shapePath}`, import.meta.url));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nodeCount = view.getUint32(4, true);
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (let node = 0; node < nodeCount; node += 1) {
    const offset = 12 + node * 20;
    const lat = view.getInt32(offset + 8, true) / 1e7;
    const lon = view.getInt32(offset + 12, true) / 1e7;
    minLon = Math.min(minLon, lon); minLat = Math.min(minLat, lat);
    maxLon = Math.max(maxLon, lon); maxLat = Math.max(maxLat, lat);
  }
  const id = url.replace(/\.rcg$/, '').replace('regions/', '');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const restrictionsSha256 = createHash('sha256').update(restrictions).digest('hex');
  const shapeSha256 = createHash('sha256').update(shapes).digest('hex');
  tiles.push({ id, url: `${url}.br?v=${sha256.slice(0, 16)}`, shapeUrl: `${shapePath}.br?v=${shapeSha256.slice(0, 16)}`, restrictionsUrl: `${restrictionsPath}?v=${restrictionsSha256.slice(0, 16)}`, bbox: coverageBbox[id] ?? [minLon, minLat, maxLon, maxLat], dataBbox: [minLon, minLat, maxLon, maxLat], bytes: bytes.byteLength, sha256, shapeBytes: shapes.byteLength, shapeSha256, restrictionsBytes: restrictions.byteLength, restrictionsSha256, detail: url !== 'overview.rcg' });
}

const ferryStatus = await readFile(new URL('../public/data/ferry-status.json', import.meta.url));
const ferryStatusHash = createHash('sha256').update(ferryStatus).digest('hex');
const manifest = { schemaVersion: 2, dataVersion: '2026-08-19-japan-shapes', coverage: 'japan', productionReady: true, elevation: 'GSI DEM z10', ferryStatusUrl: `ferry-status.json?v=${ferryStatusHash.slice(0, 16)}`, tiles };
await writeFile(new URL('../public/data/manifest.json', import.meta.url), `${JSON.stringify(manifest, null, 2)}\n`);
