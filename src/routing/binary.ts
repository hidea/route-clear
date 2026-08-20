export type TurnRule = { only: Set<number>; no: Set<number> };
export type PackedRoutingGraph = { nodeIds: Float64Array; latE7: Int32Array; lonE7: Int32Array; elevationsDm: Int16Array; flags: Uint8Array; edgeTo: Uint32Array; edgeWayIds: Float64Array; distanceDm: Uint32Array; highway: Uint8Array; surface: Uint8Array; tunnel: Uint8Array; widthDm: Int16Array; lanes: Uint8Array; urban?: Uint8Array; startBearing: Uint8Array; endBearing: Uint8Array; hairpins: Uint8Array; edgeOffsets: Uint32Array; ferryWayDistanceM: Map<number, number>; shapeOffsets?: Uint32Array; shapeView?: DataView; shapePointBase?: number; edgeAscentDm?: Uint32Array; blockedFerryWays?: Set<number>; turnRules?: Map<string, TurnRule>; turnRuleNodes?: Set<number> };

const profileDistanceM = (a: [number, number], b: [number, number]) => {
  const radius = 6_371_000, toRadians = Math.PI / 180;
  const lat1 = a[0] * toRadians, lat2 = b[0] * toRadians;
  const dLat = (b[0] - a[0]) * toRadians, dLon = (b[1] - a[1]) * toRadians;
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(value));
};

export function smoothedAscentDm(points: Array<{ lat: number; lon: number; elevationDm: number }>, radiusM = 1_000) {
  if (points.length < 2) return 0;
  const distances = new Float64Array(points.length);
  for (let index = 1; index < points.length; index += 1) {
    distances[index] = distances[index - 1] + profileDistanceM([points[index - 1].lat, points[index - 1].lon], [points[index].lat, points[index].lon]);
  }
  const smoothed = new Float64Array(points.length);
  let left = 0, right = -1, sum = 0, count = 0;
  for (let index = 0; index < points.length; index += 1) {
    while (right + 1 < points.length && distances[right + 1] <= distances[index] + radiusM) {
      right += 1;
      if (points[right].elevationDm !== -32768) { sum += points[right].elevationDm; count += 1; }
    }
    while (left < points.length && distances[left] < distances[index] - radiusM) {
      if (points[left].elevationDm !== -32768) { sum -= points[left].elevationDm; count -= 1; }
      left += 1;
    }
    smoothed[index] = count ? sum / count : -32768;
  }
  // Preserve actual graph-node elevations so adjacent edges remain continuous.
  smoothed[0] = points[0].elevationDm;
  smoothed[smoothed.length - 1] = points.at(-1)!.elevationDm;
  let ascent = 0;
  for (let index = 1; index < smoothed.length; index += 1) {
    if (smoothed[index - 1] !== -32768 && smoothed[index] !== -32768) ascent += Math.max(0, smoothed[index] - smoothed[index - 1]);
  }
  return Math.round(ascent);
}

export function parseRoutingGraph(buffer: ArrayBuffer): PackedRoutingGraph {
  const v = new DataView(buffer);
  if (buffer.byteLength < 12 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== 'RCG1') throw new Error('道路グラフ形式が不正です');
  const nc = v.getUint32(4, true), ec = v.getUint32(8, true), expected = 12 + nc * 20 + ec * 28;
  if (buffer.byteLength !== expected) throw new Error(`道路グラフサイズが不正です: ${buffer.byteLength} != ${expected}`);
  const nodeIds = new Float64Array(nc), latE7 = new Int32Array(nc), lonE7 = new Int32Array(nc), elevationsDm = new Int16Array(nc), flags = new Uint8Array(nc);
  let o = 12;
  for (let i = 0; i < nc; i++, o += 20) { nodeIds[i] = Number(v.getBigInt64(o, true)); latE7[i] = v.getInt32(o + 8, true); lonE7[i] = v.getInt32(o + 12, true); elevationsDm[i] = v.getInt16(o + 16, true); flags[i] = v.getUint8(o + 18); }
  const edgeTo = new Uint32Array(ec), edgeWayIds = new Float64Array(ec), distanceDm = new Uint32Array(ec), highway = new Uint8Array(ec), surface = new Uint8Array(ec), tunnel = new Uint8Array(ec), widthDm = new Int16Array(ec), lanes = new Uint8Array(ec), urban = new Uint8Array(ec), startBearing = new Uint8Array(ec), endBearing = new Uint8Array(ec), hairpins = new Uint8Array(ec), edgeOffsets = new Uint32Array(nc + 1);
  const ferryWayDistanceM = new Map<number, number>(), ferrySegments = new Map<number, Set<string>>();
  let current = 0;
  for (let i = 0; i < ec; i++, o += 28) { const from = v.getUint32(o, true); edgeTo[i] = v.getUint32(o + 4, true); distanceDm[i] = v.getUint32(o + 8, true); edgeWayIds[i] = Number(v.getBigInt64(o + 12, true)); highway[i] = v.getUint8(o + 20); const surfaceAndTunnel = v.getUint8(o + 21); surface[i] = surfaceAndTunnel & 0x7f; tunnel[i] = surfaceAndTunnel >> 7; widthDm[i] = v.getInt16(o + 22, true); const lanesAndUrban = v.getUint8(o + 24); lanes[i] = lanesAndUrban & 0x7f; urban[i] = lanesAndUrban >> 7; startBearing[i] = v.getUint8(o + 25); endBearing[i] = v.getUint8(o + 26); hairpins[i] = v.getUint8(o + 27); if (highway[i] === 17) { const way = edgeWayIds[i], segment = `${Math.min(from, edgeTo[i])}:${Math.max(from, edgeTo[i])}`, seen = ferrySegments.get(way) ?? new Set<string>(); if (!seen.has(segment)) { seen.add(segment); ferrySegments.set(way, seen); ferryWayDistanceM.set(way, (ferryWayDistanceM.get(way) ?? 0) + distanceDm[i] / 10); } } while (current <= from) edgeOffsets[current++] = i; }
  while (current <= nc) edgeOffsets[current++] = ec;
  return { nodeIds, latE7, lonE7, elevationsDm, flags, edgeTo, edgeWayIds, distanceDm, highway, surface, tunnel, widthDm, lanes, urban, startBearing, endBearing, hairpins, edgeOffsets, ferryWayDistanceM };
}

export function shapePoint(graph: PackedRoutingGraph, point: number): [number, number, number] {
  if (!graph.shapeView || graph.shapePointBase === undefined) throw new Error('道路形状データがありません');
  const offset = graph.shapePointBase + point * 12;
  const elevationDm = graph.shapeView.getInt16(offset + 8, true);
  return [graph.shapeView.getInt32(offset + 4, true) / 1e7, graph.shapeView.getInt32(offset, true) / 1e7, elevationDm === -32768 ? 0 : elevationDm / 10];
}

export function attachRoutingShapes(graph: PackedRoutingGraph, buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || String.fromCharCode(...new Uint8Array(buffer, 0, 4)) !== 'RCS1') throw new Error('道路形状形式が不正です');
  const edgeCount = view.getUint32(4, true), pointCount = view.getUint32(8, true);
  if (edgeCount !== graph.edgeTo.length) throw new Error('道路グラフと形状の辺数が一致しません');
  const pointBase = 12 + (edgeCount + 1) * 4;
  if (buffer.byteLength !== pointBase + pointCount * 12) throw new Error('道路形状サイズが不正です');
  const offsets = new Uint32Array(edgeCount + 1);
  for (let edge = 0; edge <= edgeCount; edge += 1) offsets[edge] = view.getUint32(12 + edge * 4, true);
  const ascent = new Uint32Array(edgeCount);
  for (let from = 0; from < graph.latE7.length; from += 1) {
    for (let edge = graph.edgeOffsets[from]; edge < graph.edgeOffsets[from + 1]; edge += 1) {
      if (graph.tunnel[edge] || graph.highway[edge] === 17 || graph.highway[edge] === 20) continue;
      const points = [{ lat: graph.latE7[from] / 1e7, lon: graph.lonE7[from] / 1e7, elevationDm: graph.elevationsDm[from] }];
      for (let point = offsets[edge]; point < offsets[edge + 1]; point += 1) {
        points.push({
          lat: view.getInt32(pointBase + point * 12, true) / 1e7,
          lon: view.getInt32(pointBase + point * 12 + 4, true) / 1e7,
          elevationDm: view.getInt16(pointBase + point * 12 + 8, true),
        });
      }
      const target = graph.edgeTo[edge];
      points.push({ lat: graph.latE7[target] / 1e7, lon: graph.lonE7[target] / 1e7, elevationDm: graph.elevationsDm[target] });
      ascent[edge] = smoothedAscentDm(points);
    }
  }
  graph.shapeOffsets = offsets;
  graph.shapeView = view;
  graph.shapePointBase = pointBase;
  graph.edgeAscentDm = ascent;
}
