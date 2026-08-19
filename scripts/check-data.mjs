import { readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile(new URL('../public/data/manifest.json', import.meta.url), 'utf8'));
const total = manifest.tiles.reduce((sum, tile) => sum + tile.bytes + (tile.shapeBytes ?? 0) + (tile.restrictionsBytes ?? 0), 0);
const largest = manifest.tiles.reduce((best, tile) => Math.max(tile.bytes, tile.shapeBytes ?? 0) > best.bytes ? { id: tile.id, bytes: Math.max(tile.bytes, tile.shapeBytes ?? 0) } : best, { bytes: 0 });
const overview = manifest.tiles.find((tile) => tile.id === 'overview');
const report = { tileCount: manifest.tiles.length, totalBytes: total, totalGiB: total / 1024 ** 3, largest: { id: largest.id, bytes: largest.bytes }, traverseInitialBytes: (overview?.bytes ?? 0) + (overview?.shapeBytes ?? 0) + (overview?.restrictionsBytes ?? 0) };
console.log(JSON.stringify(report, null, 2));
if (total >= 10 * 1024 ** 3) throw new Error('静的リリースが10GiB上限を超えています');
if (largest.bytes >= 2 * 1024 ** 3) throw new Error('単一ファイルが2GiB上限を超えています');
if (!overview || overview.bytes + (overview.shapeBytes ?? 0) >= 1.5 * 1024 ** 3) throw new Error('全国縦断の初回データが1.5GiB上限を超えています');
