import { createReadStream, createWriteStream } from 'node:fs';
import { readdir, rename, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createBrotliCompress, constants } from 'node:zlib';

const dataDir = new URL('../public/data/', import.meta.url);

async function routingDataFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const url = new URL(entry.name, directory);
    if (entry.isDirectory()) return routingDataFiles(new URL(`${entry.name}/`, directory));
    return /\.(?:rcg|rcs)$/.test(entry.name) ? [url] : [];
  }));
  return nested.flat();
}

const files = await routingDataFiles(dataDir);
for (const input of files) {
  const output = new URL(`${input.pathname}.br`, 'file://');
  const temporary = new URL(`${output.pathname}.part`, 'file://');
  const before = (await stat(input)).size;
  await pipeline(
    createReadStream(input),
    createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
    createWriteStream(temporary),
  );
  await rename(temporary, output);
  const after = (await stat(output)).size;
  await unlink(input);
  console.log(`${input.pathname.slice(dataDir.pathname.length)} ${(before / 1024 ** 2).toFixed(1)} MiB -> ${(after / 1024 ** 2).toFixed(1)} MiB`);
}

console.log(`DONE: ${files.length} files compressed; original .rcg/.rcs files removed`);
