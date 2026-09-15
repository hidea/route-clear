import { describe, expect, it } from 'vitest';
import type { PackedRoutingGraph } from './binary';
import { nearestRoadSnaps } from './roadAccess';

const graph = {
  nodeIds: new Float64Array([1, 2, 3]),
  latE7: new Int32Array([350000000, 350000000, 350010000]),
  lonE7: new Int32Array([1390000000, 1390100000, 1390100000]),
  elevationsDm: new Int16Array([10, 20, 30]), flags: new Uint8Array(3),
  edgeTo: new Uint32Array([1, 0, 2, 1]), edgeWayIds: new Float64Array(4),
  distanceDm: new Uint32Array(4), highway: new Uint8Array([10, 10, 10, 10]),
  surface: new Uint8Array(4), tunnel: new Uint8Array(4), widthDm: new Int16Array(4), lanes: new Uint8Array(4),
  startBearing: new Uint8Array(4), endBearing: new Uint8Array(4), hairpins: new Uint8Array(4),
  edgeOffsets: new Uint32Array([0, 1, 3, 4]), ferryWayDistanceM: new Map(),
} satisfies PackedRoutingGraph;

describe('road endpoint access', () => {
  it('keeps a control point on its road segment instead of snapping to a nearer parallel-road node', () => {
    const point = { lat: 35.00001, lon: 139.0005 };
    const start = nearestRoadSnaps(graph, point, 'start', 1)[0];
    const goal = nearestRoadSnaps(graph, point, 'goal', 1)[0];

    expect(start.node).toBe(1);
    expect(start.access[0].slice(0, 2)).toEqual([point.lon, point.lat]);
    expect(start.access[1][1]).toBeCloseTo(35);
    expect(start.access.at(-1)!.slice(0, 2)).toEqual([139.01, 35]);
    expect(start.snapDistanceM).toBeCloseTo(1.1132, 1);
    expect(start.accessDistanceM).toBeGreaterThan(800);
    expect(goal.node).toBe(0);
    expect(goal.access[0].slice(0, 2)).toEqual([139, 35]);
    expect(goal.access.at(-1)!.slice(0, 2)).toEqual([point.lon, point.lat]);
  });
});
