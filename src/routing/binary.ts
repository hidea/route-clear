export type TurnRule = { only: Set<number>; no: Set<number> };
export type PackedRoutingGraph = { nodeIds: Float64Array; latE7: Int32Array; lonE7: Int32Array; elevationsDm: Int16Array; flags: Uint8Array; edgeTo: Uint32Array; edgeWayIds: Float64Array; distanceDm: Uint32Array; highway: Uint8Array; surface: Uint8Array; tunnel: Uint8Array; widthDm: Int16Array; lanes: Uint8Array; urban?: Uint8Array; startBearing: Uint8Array; endBearing: Uint8Array; hairpins: Uint8Array; edgeOffsets: Uint32Array; ferryWayDistanceM: Map<number, number>; shapeOffsets?: Uint32Array; shapeView?: DataView; shapePointBase?: number; edgeAscentDm?: Uint32Array; blockedFerryWays?: Set<number>; turnRules?: Map<string, TurnRule>; turnRuleNodes?: Set<number> };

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
      let previous = graph.elevationsDm[from];
      for (let point = offsets[edge]; point < offsets[edge + 1]; point += 1) {
        const elevation = view.getInt16(pointBase + point * 12 + 8, true);
        if (previous !== -32768 && elevation !== -32768 && elevation > previous) ascent[edge] += elevation - previous;
        previous = elevation;
      }
      const targetElevation = graph.elevationsDm[graph.edgeTo[edge]];
      if (previous !== -32768 && targetElevation !== -32768 && targetElevation > previous) ascent[edge] += targetElevation - previous;
    }
  }
  graph.shapeOffsets = offsets;
  graph.shapeView = view;
  graph.shapePointBase = pointBase;
  graph.edgeAscentDm = ascent;
}
