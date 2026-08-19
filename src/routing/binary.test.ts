import { describe, expect, it } from 'vitest';
import { attachRoutingShapes, parseRoutingGraph, shapePoint } from './binary';
import type { PackedRoutingGraph } from './binary';

describe('RCG binary graph', () => {
  it('rejects an invalid header', () => expect(() => parseRoutingGraph(new Uint8Array([1, 2, 3, 4]).buffer)).toThrow());
  it('attaches intermediate geometry and elevation profiles', () => {
    const graph = {
      edgeTo: new Uint32Array([1]), edgeOffsets: new Uint32Array([0, 1, 1]),
      latE7: new Int32Array([350000000, 350010000]), lonE7: new Int32Array([1350000000, 1350100000]),
      elevationsDm: new Int16Array([0, 0]), tunnel: new Uint8Array(1), highway: new Uint8Array([3]),
    } as PackedRoutingGraph;
    const buffer = new ArrayBuffer(32);
    const view = new DataView(buffer);
    new Uint8Array(buffer, 0, 4).set([82, 67, 83, 49]);
    view.setUint32(4, 1, true); view.setUint32(8, 1, true);
    view.setUint32(12, 0, true); view.setUint32(16, 1, true);
    view.setInt32(20, 350005000, true); view.setInt32(24, 1350050000, true); view.setInt16(28, 120, true);
    attachRoutingShapes(graph, buffer);
    expect(shapePoint(graph, 0)).toEqual([135.005, 35.0005, 12]);
    expect(graph.edgeAscentDm?.[0]).toBe(120);
  });
});
