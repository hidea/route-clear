import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const osmDir = new URL('.cache/osm/', root);
const workDir = new URL('.cache/generated/', root);
const dataDir = new URL('public/data/', root);
const regionDir = new URL('public/data/regions/', root);

const sources = [
  { id: 'japan', url: 'https://download.geofabrik.de/asia/japan-latest.osm.pbf', overview: true },
  ...['chubu', 'chugoku', 'hokkaido', 'kansai', 'kanto', 'kyushu', 'shikoku', 'tohoku'].map((id) => ({
    id: id === 'chubu' || id === 'chugoku' || id === 'kansai' || id === 'kanto' || id === 'tohoku' ? `${id}-region` : id,
    sourceId: id,
    url: `https://download.geofabrik.de/asia/japan/${id}-latest.osm.pbf`,
    overview: false,
  })),
];

const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });

async function existsWithData(path) {
  try { return (await stat(path)).size > 1_000_000; } catch { return false; }
}

async function download(source) {
  const filename = `${source.id}-latest.osm.pbf`;
  const target = new URL(filename, osmDir);
  if (await existsWithData(target)) { console.log(`CACHE ${filename}`); return target; }
  const temporary = new URL(`${filename}.part`, osmDir);
  console.log(`DOWNLOAD ${source.url}`);
  const response = await fetch(source.url);
  if (!response.ok || !response.body) throw new Error(`PBF download failed: ${response.status} ${source.url}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
  await rename(temporary, target);
  return target;
}

await Promise.all([osmDir, workDir, dataDir, regionDir].map((directory) => mkdir(directory, { recursive: true })));
run('cargo', ['build', '--release', '--manifest-path', 'tools/graph-builder/Cargo.toml', '--bins']);

for (const source of sources) {
  const input = await download(source);
  const outputName = source.overview ? 'overview.rcg' : `regions/${source.id}.rcg`;
  const shapeName = outputName.replace(/\.rcg$/, '.rcs');
  const raw = new URL(`${source.id}-raw.rcg`, workDir);
  const next = new URL(`${source.id}-next.rcg`, workDir);
  const rawShape = new URL(`${source.id}-raw.rcs`, workDir);
  const nextShape = new URL(`${source.id}-next.rcs`, workDir);
  console.log(`GRAPH ${source.id}`);
  run('tools/graph-builder/target/release/route-clear-graph-builder', [
    '--input', input.pathname, '--output', raw.pathname, ...(source.overview ? ['--overview'] : []),
  ]);
  run('tools/graph-builder/target/release/enrich_elevation', [
    '--input', raw.pathname, '--output', next.pathname,
    '--shape-input', rawShape.pathname, '--shape-output', nextShape.pathname,
  ]);
  await rename(next, new URL(outputName, dataDir));
  await rename(nextShape, new URL(shapeName, dataDir));
  await Promise.all([unlink(raw), unlink(rawShape)]);
  const restrictionName = source.overview ? 'overview-restrictions.json' : `regions/${source.id}-restrictions.json`;
  run('tools/graph-builder/target/release/extract_restrictions', ['--input', input.pathname, '--output', new URL(restrictionName, dataDir).pathname]);
}

run('node', ['scripts/merge-routing-graphs.mjs', 'regions/chugoku-region.rcg', 'regions/shikoku.rcg', 'regions/setouchi-corridor.rcg']);
const setouchiRestrictions = [
  ...JSON.parse(await readFile(new URL('regions/chugoku-region-restrictions.json', dataDir), 'utf8')),
  ...JSON.parse(await readFile(new URL('regions/shikoku-restrictions.json', dataDir), 'utf8')),
];
await writeFile(new URL('regions/setouchi-corridor-restrictions.json', dataDir), `${JSON.stringify(setouchiRestrictions)}\n`);

await copyFile(new URL('config/ferry-status.json', root), new URL('ferry-status.json', dataDir));
run('node', ['scripts/build-manifest.mjs']);
run('node', ['scripts/check-data.mjs']);
run('node', ['scripts/compress-data.mjs']);
console.log('DONE public/data');
