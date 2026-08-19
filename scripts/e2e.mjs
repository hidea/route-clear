import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'block' });
const page = await context.newPage();
await page.addInitScript(() => localStorage.setItem('route-clear-profile-v2', JSON.stringify({ maxFerryLegKm: 120 })));
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => { if (message.type() === 'error' && !message.text().includes('tile.openstreetmap.org')) errors.push(message.text()); });
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'domcontentloaded' });
const map = page.locator('.maplibregl-canvas');
await map.waitFor();
const box = await map.boundingBox();
if (!box) throw new Error('地図を取得できませんでした');
for (const [x, y] of [[0.35, 0.45], [0.45, 0.5], [0.55, 0.55], [0.65, 0.6]]) {
  await map.click({ position: { x: box.width * x, y: box.height * y } });
}
if (await page.getByText('VIA 1', { exact: true }).count() !== 1 || await page.getByText('VIA 2', { exact: true }).count() !== 1) throw new Error('連続クリックが経由地点として追加されませんでした');
await page.getByRole('button', { name: '佐多岬 → 宗谷岬に戻す' }).click();
if (await page.locator('#maxFerryLegKm').inputValue() !== '120') throw new Error('保存済み係数が維持されませんでした');
await page.getByRole('button', { name: '係数をデフォルト設定に戻す' }).click();
if (await page.locator('#maxFerryLegKm').inputValue() !== '80') throw new Error('デフォルト設定へ戻せませんでした');
await page.getByRole('button', { name: 'betterなルートを探索' }).click();
await page.getByText('関門海峡経由').waitFor({ timeout: 120_000 });
await page.getByText('臼杵→八幡浜フェリー経由').waitFor({ timeout: 120_000 });
const alternatives = [];
for (const name of ['関門海峡経由', '臼杵→八幡浜フェリー経由']) {
  await page.getByText(name).click();
  alternatives.push({ name, distance: await page.locator('.headline-stat strong').textContent(), duration: await page.locator('.headline-stat em').textContent(), ferryLoss: await page.getByText('フェリーロス').locator('..').locator('dd').textContent() });
}
await page.getByText('関門海峡経由').click();
const distance = await page.locator('.headline-stat strong').textContent();
const elevation = await page.getByText('獲得標高').locator('..').locator('dd').textContent();
const downloadPromise = page.waitForEvent('download');
await page.getByRole('button', { name: 'GPXをダウンロード' }).click();
const download = await downloadPromise;
const stream = await download.createReadStream();
let gpxBytes = 0;
const gpxChunks = [];
for await (const chunk of stream) { gpxBytes += chunk.length; gpxChunks.push(chunk); }
const gpxTrackpoints = (Buffer.concat(gpxChunks).toString('utf8').match(/<trkpt /g) ?? []).length;
console.log(JSON.stringify({ distance, elevation, alternatives, gpxBytes, gpxTrackpoints, filename: download.suggestedFilename(), errors }, null, 2));
if (errors.length || gpxBytes < 1_000 || gpxTrackpoints < 20_000 || !distance?.includes('km')) process.exitCode = 1;
await browser.close();
