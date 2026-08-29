import { readFile, writeFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';

const root = new URL('../public/data/', import.meta.url);
const sources = process.argv.slice(2, -1);
const output = process.argv.at(-1);
if (sources.length < 2 || !output) throw new Error('usage: merge-routing-graphs.mjs <input...> <output>');

async function readMaybeCompressed(path) {
  try { return await readFile(new URL(path, root)); }
  catch { return brotliDecompressSync(await readFile(new URL(`${path}.br`, root))); }
}

function parseGraph(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RCG1') throw new Error('invalid RCG');
  const nodes = bytes.readUInt32LE(4), edges = bytes.readUInt32LE(8), edgeBase = 12 + nodes * 20;
  return {
    nodeRows: Array.from({ length: nodes }, (_, index) => bytes.subarray(12 + index * 20, 32 + index * 20)),
    edgeRows: Array.from({ length: edges }, (_, index) => bytes.subarray(edgeBase + index * 28, edgeBase + (index + 1) * 28)),
  };
}

function parseShapes(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RCS1') throw new Error('invalid RCS');
  const edges = bytes.readUInt32LE(4), pointBase = 12 + (edges + 1) * 4;
  return Array.from({ length: edges }, (_, index) => {
    const start = bytes.readUInt32LE(12 + index * 4), end = bytes.readUInt32LE(16 + index * 4);
    return bytes.subarray(pointBase + start * 12, pointBase + end * 12);
  });
}

const graphs = [];
for (const source of sources) {
  const graph = parseGraph(await readMaybeCompressed(source));
  graphs.push({ ...graph, shapes: parseShapes(await readMaybeCompressed(source.replace(/\.rcg$/, '.rcs'))) });
}
const nodesById = new Map();
for (const graph of graphs) for (const row of graph.nodeRows) if (!nodesById.has(row.readBigInt64LE(0))) nodesById.set(row.readBigInt64LE(0), row);
const nodeRows = [...nodesById.values()].sort((a, b) => a.readBigInt64LE(0) < b.readBigInt64LE(0) ? -1 : 1);
const nodeIndex = new Map(nodeRows.map((row, index) => [row.readBigInt64LE(0), index]));
const edgesByKey = new Map();
for (const graph of graphs) for (let index = 0; index < graph.edgeRows.length; index += 1) {
  const sourceRow = graph.edgeRows[index];
  const fromId = graph.nodeRows[sourceRow.readUInt32LE(0)].readBigInt64LE(0), toId = graph.nodeRows[sourceRow.readUInt32LE(4)].readBigInt64LE(0), wayId = sourceRow.readBigInt64LE(12);
  const key = `${fromId}:${toId}:${wayId}`;
  if (edgesByKey.has(key)) continue;
  const row = Buffer.from(sourceRow); row.writeUInt32LE(nodeIndex.get(fromId), 0); row.writeUInt32LE(nodeIndex.get(toId), 4);
  edgesByKey.set(key, { row, shape: graph.shapes[index] });
}
const edges = [...edgesByKey.values()].sort((a, b) => a.row.readUInt32LE(0) - b.row.readUInt32LE(0) || a.row.readUInt32LE(4) - b.row.readUInt32LE(4));
const graphHeader = Buffer.alloc(12); graphHeader.write('RCG1'); graphHeader.writeUInt32LE(nodeRows.length, 4); graphHeader.writeUInt32LE(edges.length, 8);
await writeFile(new URL(output, root), Buffer.concat([graphHeader, ...nodeRows, ...edges.map(({ row }) => row)]));
const pointCount = edges.reduce((sum, { shape }) => sum + shape.length / 12, 0);
const shapeHeader = Buffer.alloc(12 + (edges.length + 1) * 4); shapeHeader.write('RCS1'); shapeHeader.writeUInt32LE(edges.length, 4); shapeHeader.writeUInt32LE(pointCount, 8);
let offset = 0;
for (let index = 0; index < edges.length; index += 1) { shapeHeader.writeUInt32LE(offset, 12 + index * 4); offset += edges[index].shape.length / 12; }
shapeHeader.writeUInt32LE(offset, 12 + edges.length * 4);
await writeFile(new URL(output.replace(/\.rcg$/, '.rcs'), root), Buffer.concat([shapeHeader, ...edges.map(({ shape }) => shape)]));
console.log(`merged ${sources.join(', ')}: ${nodeRows.length} nodes, ${edges.length} edges`);
