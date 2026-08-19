import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { attachRoutingShapes, parseRoutingGraph } from '../src/routing/binary';
import { nearestPackedNode, packedAStar } from '../src/routing/packedAstar';
import { DEFAULT_PROFILE } from '../src/types';

const bytes = readFileSync(new URL('../public/data/overview.rcg', import.meta.url));
const graph = parseRoutingGraph(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
const shapeBytes = readFileSync(new URL('../public/data/overview.rcs', import.meta.url));
attachRoutingShapes(graph, shapeBytes.buffer.slice(shapeBytes.byteOffset, shapeBytes.byteOffset + shapeBytes.byteLength));
const restrictions = JSON.parse(readFileSync(new URL('../public/data/overview-restrictions.json', import.meta.url), 'utf8')) as Array<{ fromWay: number; viaNode: number; toWay: number; only: boolean }>;
graph.turnRules = new Map();
graph.turnRuleNodes = new Set();
const ferryStatus = JSON.parse(readFileSync(new URL('../public/data/ferry-status.json', import.meta.url), 'utf8')) as { blockedWayIds: Array<{ wayId: number }> };
graph.blockedFerryWays = new Set(ferryStatus.blockedWayIds.map((entry) => entry.wayId));
for (const restriction of restrictions) {
  const key = `${restriction.viaNode}:${restriction.fromWay}`;
  const rule = graph.turnRules.get(key) ?? { only: new Set<number>(), no: new Set<number>() };
  (restriction.only ? rule.only : rule.no).add(restriction.toWay);
  graph.turnRules.set(key, rule);
  graph.turnRuleNodes.add(restriction.viaNode);
}
const started = performance.now();
const start = nearestPackedNode(graph, { lat: 30.994, lon: 130.660 });
const goal = nearestPackedNode(graph, { lat: 45.523, lon: 141.936 });
const snapped = performance.now();
const path = packedAStar(graph, start, goal, DEFAULT_PROFILE);
const routed = performance.now();
const seen = new Uint8Array(graph.latE7.length);
const queue = new Uint32Array(graph.latE7.length);
let head = 0;
let tail = 0;
let minLat = 90;
let maxLat = -90;
let minLon = 180;
let maxLon = -180;
const ferries: unknown[] = [];
const trains: unknown[] = [];
queue[tail++] = start;
seen[start] = 1;
while (head < tail) {
  const node = queue[head++];
  const lat = graph.latE7[node] / 1e7;
  const lon = graph.lonE7[node] / 1e7;
  minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
  minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
  for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
    const to = graph.edgeTo[edge];
    if (!seen[to]) { seen[to] = 1; queue[tail++] = to; }
  }
}
for (let node = 0; node < graph.latE7.length; node += 1) for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) if (graph.highway[edge] === 20) trains.push({ node, to: graph.edgeTo[edge], lat: graph.latE7[node] / 1e7, lon: graph.lonE7[node] / 1e7, reachable: Boolean(seen[node]) });
for (let node = 0; node < graph.latE7.length; node += 1) {
  if (graph.latE7[node] < 400_000_000 || graph.latE7[node] > 420_000_000) continue;
  for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
    if (graph.highway[edge] === 17) {
      ferries.push({ node, lat: graph.latE7[node] / 1e7, lon: graph.lonE7[node] / 1e7, reachable: Boolean(seen[node]), degree: graph.edgeOffsets[node + 1] - graph.edgeOffsets[node] });
      break;
    }
  }
}
let distanceM = 0;
let ferryEdges = 0;
let trainEdges = 0;
let shapePoints = 0;
let ascentM = 0;
const selectedFerryWays = new Set<number>();
for (let index = 1; index < path.length; index += 1) {
  const from = path[index - 1];
  const to = path[index];
  for (let edge = graph.edgeOffsets[from]; edge < graph.edgeOffsets[from + 1]; edge += 1) {
    if (graph.edgeTo[edge] === to) {
      distanceM += graph.distanceDm[edge] / 10;
      ferryEdges += Number(graph.highway[edge] === 17);
      if (graph.highway[edge] === 17) selectedFerryWays.add(graph.edgeWayIds[edge]);
      trainEdges += Number(graph.highway[edge] === 20);
      shapePoints += (graph.shapeOffsets?.[edge + 1] ?? 0) - (graph.shapeOffsets?.[edge] ?? 0);
      ascentM += (graph.edgeAscentDm?.[edge] ?? 0) / 10;
      break;
    }
  }
}
console.log(JSON.stringify({
  nodes: graph.latE7.length,
  edges: graph.edgeTo.length,
  start: [graph.latE7[start] / 1e7, graph.lonE7[start] / 1e7],
  goal: [graph.latE7[goal] / 1e7, graph.lonE7[goal] / 1e7],
  pathNodes: path.length,
  distanceKm: Math.round(distanceM / 100) / 10,
  ferryEdges,
  trainEdges,
  shapePoints,
  ascentM: Math.round(ascentM),
  ferryLegs: [...selectedFerryWays].map((way) => ({ way, km: Math.round((graph.ferryWayDistanceM.get(way) ?? 0) / 100) / 10 })),
  snapMs: Math.round(snapped - started),
  routeMs: Math.round(routed - snapped),
  reachable: tail,
  reachableBounds: [minLon, minLat, maxLon, maxLat],
  ferries: ferries.slice(0, 30),
  trains,
}, null, 2));
