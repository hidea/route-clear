import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE } from '../types';
import type { PackedRoutingGraph } from './binary';
import { advanceSignalCluster, expectedRightTurnLoss, nearestPackedNodes, packedAStar, packedAStarDetailed, packedEdgeLosses, packedHasConnection, packedSignalStopProbability, uncontrolledTurn } from './packedAstar';

const graph: PackedRoutingGraph = {
  nodeIds: new Float64Array([1, 2, 3, 4]),
  latE7: new Int32Array([350000000, 350000000, 350010000, 350010000]),
  lonE7: new Int32Array([1350000000, 1350100000, 1350000000, 1350100000]),
  elevationsDm: new Int16Array([0, 700, 0, 0]),
  flags: new Uint8Array([0, 1, 0, 0]),
  edgeTo: new Uint32Array([1, 2, 3, 3]),
  edgeWayIds: new Float64Array([10, 20, 10, 20]),
  distanceDm: new Uint32Array([10000, 10500, 10000, 10500]),
  highway: new Uint8Array([3, 5, 3, 5]), surface: new Uint8Array(4), tunnel: new Uint8Array(4), widthDm: new Int16Array([40, 40, 40, 40]), lanes: new Uint8Array([2, 2, 2, 2]),
  startBearing: new Uint8Array(4), endBearing: new Uint8Array(4), hairpins: new Uint8Array(4), edgeOffsets: new Uint32Array([0, 2, 3, 4, 4]),
  ferryWayDistanceM: new Map(),
};

describe('packed routing costs', () => {
  it('snaps a control point to its nearby local street when detail snapping is enabled', () => {
    const snapGraph = {
      ...graph,
      latE7: new Int32Array([350000000, 350000000]),
      lonE7: new Int32Array([1350000000, 1350100000]),
      edgeTo: new Uint32Array([1, 0]),
      highway: new Uint8Array([10, 3]),
      edgeOffsets: new Uint32Array([0, 1, 2]),
    };
    const point = { lat: 35, lon: 135.00001 };

    expect(nearestPackedNodes(snapGraph, point, 1, false)).toEqual([1]);
    expect(nearestPackedNodes(snapGraph, point, 1, true)).toEqual([0]);
  });
  it('models correlated green and red right-turn outcomes', () => expect(expectedRightTurnLoss(DEFAULT_PROFILE)).toBeCloseTo(29));
  it('uses the measured T-head loss when no straight exit exists', () => {
    const turnGraph = {
      ...graph,
      flags: new Uint8Array(4),
      edgeTo: new Uint32Array([1, 2]), edgeWayIds: new Float64Array([10, 20]),
      highway: new Uint8Array([3, 3]), startBearing: new Uint8Array([0, 64]), endBearing: new Uint8Array([0, 64]),
      edgeOffsets: new Uint32Array([0, 1, 2, 2, 2]),
    };
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'right', seconds: 21 });
    turnGraph.flags[1] = 1;
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE).seconds).toBe(0);
  });
  it('uses the ordinary uncontrolled-right loss when a straight exit exists', () => {
    const turnGraph = {
      ...graph,
      flags: new Uint8Array(4),
      edgeTo: new Uint32Array([1, 2, 3]), edgeWayIds: new Float64Array([10, 20, 30]),
      highway: new Uint8Array([3, 3, 3]), startBearing: new Uint8Array([0, 64, 0]), endBearing: new Uint8Array([0, 64, 0]),
      edgeOffsets: new Uint32Array([0, 1, 3, 3, 3]),
    };
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'right', seconds: 25 });
  });
  it('adds the measured gap-wait loss when turning right onto a major road', () => {
    const turnGraph = {
      ...graph,
      flags: new Uint8Array(4),
      edgeTo: new Uint32Array([1, 2, 3]), edgeWayIds: new Float64Array([10, 20, 30]),
      highway: new Uint8Array([10, 3, 10]), startBearing: new Uint8Array([0, 64, 0]), endBearing: new Uint8Array([0, 64, 0]),
      edgeOffsets: new Uint32Array([0, 1, 3, 3, 3]),
    };
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'right', seconds: 34 });
  });
  it('adds a gap-wait loss when crossing a major urban road without signals', () => {
    const crossingGraph = {
      ...graph,
      flags: new Uint8Array(4), urban: new Uint8Array([1, 1, 1]),
      edgeTo: new Uint32Array([1, 2, 3]), edgeWayIds: new Float64Array([10, 10, 30]),
      highway: new Uint8Array([10, 10, 3]), startBearing: new Uint8Array([0, 0, 64]), endBearing: new Uint8Array([0, 0, 64]),
      edgeOffsets: new Uint32Array([0, 1, 3, 3, 3]),
    };
    expect(uncontrolledTurn(crossingGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'straight', seconds: 11 });
    crossingGraph.urban.fill(0);
    expect(uncontrolledTurn(crossingGraph, 0, 1, 1, DEFAULT_PROFILE).seconds).toBe(0);
  });
  it('adds a comfort penalty at a signalized Y-junction right branch', () => {
    const yGraph = {
      ...graph,
      flags: new Uint8Array([0, 1, 0, 0]),
      edgeTo: new Uint32Array([1, 2, 3]), edgeWayIds: new Float64Array([10, 20, 30]),
      highway: new Uint8Array([3, 3, 3]), startBearing: new Uint8Array([0, 21, 235]), endBearing: new Uint8Array([0, 21, 235]),
      edgeOffsets: new Uint32Array([0, 1, 3, 3, 3]),
    };
    expect(uncontrolledTurn(yGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'straight', seconds: 8 });
  });
  it('adds the left-turn slowdown at a signal', () => {
    const turnGraph = {
      ...graph,
      flags: new Uint8Array([0, 1, 0, 0]),
      edgeTo: new Uint32Array([1, 2]), edgeWayIds: new Float64Array([10, 20]),
      highway: new Uint8Array([3, 3]), startBearing: new Uint8Array([0, 192]), endBearing: new Uint8Array([0, 192]),
      edgeOffsets: new Uint32Array([0, 1, 2, 2, 2]),
    };
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'left', seconds: 6 });
  });
  it('adjusts signal probability for the road hierarchy', () => {
    const signalGraph = {
      ...graph,
      flags: new Uint8Array([0, 1, 0, 0]),
      edgeTo: new Uint32Array([1, 2, 3]), edgeWayIds: new Float64Array([10, 10, 20]),
      highway: new Uint8Array([3, 3, 10]), edgeOffsets: new Uint32Array([0, 1, 3, 3, 3]),
    };
    expect(packedSignalStopProbability(signalGraph, 0, DEFAULT_PROFILE)).toBeCloseTo(0.25);
    const sideRoadGraph = { ...signalGraph, highway: new Uint8Array([10, 10, 3]) };
    expect(packedSignalStopProbability(sideRoadGraph, 0, DEFAULT_PROFILE)).toBeCloseTo(0.4);
    const equalRoadGraph = { ...signalGraph, highway: new Uint8Array([3, 3, 3]) };
    expect(packedSignalStopProbability(equalRoadGraph, 0, DEFAULT_PROFILE)).toBeCloseTo(0.4);
  });
  it('uses the ascent per 100m coefficient', () => expect(packedEdgeLosses(graph, 0, 0, DEFAULT_PROFILE).steepClimb).toBeCloseTo(168));
  it('uses configured speeds for grade2 and rougher unpaved surfaces', () => {
    const surfaced = { ...graph, surface: new Uint8Array([6, 7, 0, 0]) };
    expect(packedEdgeLosses(surfaced, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(225);
    expect(packedEdgeLosses(surfaced, 0, 0, DEFAULT_PROFILE).steepClimb).toBeCloseTo(168 * 27 / 16);
    expect(packedEdgeLosses(surfaced, 0, 1, DEFAULT_PROFILE).base).toBeCloseTo(378);
  });
  it('applies an urban road-class factor relative to cruise speed', () => {
    const urbanGraph = { ...graph, urban: new Uint8Array([1, 1, 0, 0]) };
    expect(packedEdgeLosses(urbanGraph, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(1000 / (27 * 0.94 / 3.6));
    expect(packedEdgeLosses(urbanGraph, 0, 1, DEFAULT_PROFILE).base).toBeCloseTo(1050 / (27 * 0.92 / 3.6));
  });
  it('limits an explicitly bicycle-accessible sidewalk to 60% of cruise speed', () => {
    const sidewalk = { ...graph, highway: new Uint8Array([18, 5, 3, 5]) };
    expect(packedEdgeLosses(sidewalk, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(1000 / (27 * 0.6 / 3.6));
  });
  it('treats bicycle=dismount links as fixed 3 km/h walking connections', () => {
    const dismount = { ...graph, highway: new Uint8Array([21, 5, 3, 5]) };
    expect(packedEdgeLosses(dismount, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(1000 / (3 / 3.6));
  });
  it('treats sidewalks without explicit bicycle access as fixed 3 km/h walking connections', () => {
    const walking = { ...graph, highway: new Uint8Array([22, 5, 3, 5]) };
    expect(packedEdgeLosses(walking, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(1000 / (3 / 3.6));
  });
  it('treats a path with unknown surface as a fixed 3 km/h walking connection', () => {
    const trail = { ...graph, highway: new Uint8Array([15, 5, 3, 5]) };
    expect(packedEdgeLosses(trail, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(1000 / (3 / 3.6));
    expect(packedEdgeLosses(trail, 0, 0, DEFAULT_PROFILE).steepClimb).toBeCloseTo(168 * 9);
  });
  it('treats a track with unknown surface as grade3 or worse', () => {
    const track = { ...graph, highway: new Uint8Array([14, 5, 3, 5]) };
    expect(packedEdgeLosses(track, 0, 0, DEFAULT_PROFILE).base).toBeCloseTo(1000 / (10 / 3.6));
    expect(packedEdgeLosses(track, 0, 0, DEFAULT_PROFILE).steepClimb).toBeCloseTo(168 * 27 / 10);
  });
  it('counts closely spaced signals on the same OSM way as one intersection', () => {
    const signalGraph = {
      ...graph,
      flags: new Uint8Array([0, 1, 1, 1]),
      edgeTo: new Uint32Array([1, 2, 3]), edgeWayIds: new Float64Array([10, 10, 10]),
      distanceDm: new Uint32Array([200, 200, 200]), highway: new Uint8Array([3, 3, 3]),
      startBearing: new Uint8Array(3), endBearing: new Uint8Array(3), edgeOffsets: new Uint32Array([0, 1, 2, 3, 3]),
    };
    let state = { count: 0, distanceM: 0 };
    const first = advanceSignalCluster(signalGraph, -1, 0, 0, state); state = first.state;
    const second = advanceSignalCluster(signalGraph, 0, 1, 1, state); state = second.state;
    const third = advanceSignalCluster(signalGraph, 1, 2, 2, state);
    expect([first.factor, second.factor, third.factor]).toEqual([1, 0, 0]);
  });
  it('keeps nearby signals on different OSM ways as separate intersections', () => {
    const signalGraph = {
      ...graph,
      flags: new Uint8Array([0, 1, 1]),
      edgeTo: new Uint32Array([1, 2]), edgeWayIds: new Float64Array([10, 11]),
      distanceDm: new Uint32Array([200, 200]), highway: new Uint8Array([3, 3]),
      startBearing: new Uint8Array(2), endBearing: new Uint8Array(2), edgeOffsets: new Uint32Array([0, 1, 2, 2]),
    };
    const first = advanceSignalCluster(signalGraph, -1, 0, 0, { count: 0, distanceM: 0 });
    const second = advanceSignalCluster(signalGraph, 0, 1, 1, first.state);
    expect([first.factor, second.factor]).toEqual([1, 1]);
  });
  it('keeps signals more than 45 m apart as separate intersections', () => {
    const signalGraph = {
      ...graph,
      flags: new Uint8Array([0, 1, 1]),
      edgeTo: new Uint32Array([1, 2]), edgeWayIds: new Float64Array([10, 10]),
      distanceDm: new Uint32Array([200, 500]), highway: new Uint8Array([3, 3]),
      startBearing: new Uint8Array(2), endBearing: new Uint8Array(2), edgeOffsets: new Uint32Array([0, 1, 2, 2]),
    };
    const first = advanceSignalCluster(signalGraph, -1, 0, 0, { count: 0, distanceM: 0 });
    const second = advanceSignalCluster(signalGraph, 0, 1, 1, first.state);
    expect([first.factor, second.factor]).toEqual([1, 1]);
  });
  it('uses cumulative shape-profile ascent when available', () => {
    const profiled = { ...graph, edgeAscentDm: new Uint32Array([1200, 0, 0, 0]) };
    expect(packedEdgeLosses(profiled, 0, 0, DEFAULT_PROFILE).steepClimb).toBeCloseTo(288);
  });
  it('does not count surface DEM ascent above a tunnel', () => {
    const tunnelGraph = { ...graph, tunnel: new Uint8Array([1, 0, 0, 0]) };
    expect(packedEdgeLosses(tunnelGraph, 0, 0, DEFAULT_PROFILE).ascentM).toBe(0);
    expect(packedEdgeLosses(tunnelGraph, 0, 0, DEFAULT_PROFILE).steepClimb).toBe(0);
  });
  it('avoids the signal and steep edge', () => expect(packedAStar(graph, 0, 3, DEFAULT_PROFILE)).toEqual([0, 2, 3]));
  it('treats cycleway edges as 3 km/h walking links when configured', () => {
    const cyclewayGraph = { ...graph, highway: new Uint8Array([16, 5, 16, 5]), elevationsDm: new Int16Array(4), flags: new Uint8Array(4) };
    expect(packedAStar(cyclewayGraph, 0, 3, DEFAULT_PROFILE)).toEqual([0, 1, 3]);
    expect(packedEdgeLosses(cyclewayGraph, 0, 0, { ...DEFAULT_PROFILE, cyclewaysAsWalking: true }).base).toBeCloseTo(1000 / (3 / 3.6));
    expect(packedAStar(cyclewayGraph, 0, 3, { ...DEFAULT_PROFILE, cyclewaysAsWalking: true })).toEqual([0, 2, 3]);
  });
  it('preserves the selected edge when parallel ways share both nodes', () => {
    const parallel = {
      ...graph,
      nodeIds: new Float64Array([1, 2]), latE7: new Int32Array([350000000, 350001000]), lonE7: new Int32Array([1350000000, 1350010000]),
      elevationsDm: new Int16Array(2), flags: new Uint8Array(2),
      edgeTo: new Uint32Array([1, 1]), edgeWayIds: new Float64Array([640499388, 41189093]), distanceDm: new Uint32Array([958, 281]),
      highway: new Uint8Array([12, 1]), surface: new Uint8Array(2), tunnel: new Uint8Array(2), widthDm: new Int16Array([40, 40]), lanes: new Uint8Array([0, 2]),
      startBearing: new Uint8Array(2), endBearing: new Uint8Array(2), hairpins: new Uint8Array(2), edgeOffsets: new Uint32Array([0, 2, 2]), ferryWayDistanceM: new Map(),
    };
    expect(packedAStarDetailed(parallel, 0, 1, DEFAULT_PROFILE)).toEqual({ nodes: [0, 1], edges: [1] });
  });
  it('applies an OSM no-turn transition', () => {
    const profile = { ...DEFAULT_PROFILE, signalStopProbability: 0, signalPassSlowdownSeconds: 0, ascentLossSecondsPer100M: 0 };
    const restricted = { ...graph, turnRules: new Map([['2:10', { only: new Set<number>(), no: new Set([10]) }]]) };
    expect(packedAStar(graph, 0, 3, profile)).toEqual([0, 1, 3]);
    expect(packedAStar(restricted, 0, 3, profile)).toEqual([0, 2, 3]);
  });
  it('rejects a ferry way longer than the configured leg limit', () => {
    const ferryGraph = { ...graph, highway: new Uint8Array([17, 5, 17, 5]), ferryWayDistanceM: new Map([[10, 200_000]]) };
    const profile = { ...DEFAULT_PROFILE, signalStopProbability: 0, signalPassSlowdownSeconds: 0, ascentLossSecondsPer100M: 0, ferrySpeedKmh: 100 };
    expect(packedAStar(ferryGraph, 0, 3, profile)).toEqual([0, 2, 3]);
  });
  it('rejects every ferry way when the configured leg limit is zero', () => {
    const ferryGraph = { ...graph, highway: new Uint8Array([17, 5, 17, 5]), ferryWayDistanceM: new Map([[10, 1]]) };
    const profile = { ...DEFAULT_PROFILE, signalStopProbability: 0, signalPassSlowdownSeconds: 0, ascentLossSecondsPer100M: 0, maxFerryLegKm: 0 };
    expect(packedAStar(ferryGraph, 0, 3, profile)).toEqual([0, 2, 3]);
    expect(packedHasConnection(ferryGraph, [0], [1], profile)).toBe(false);
    expect(packedHasConnection(ferryGraph, [0], [3], profile)).toBe(true);
  });
  it('always rejects a suspended ferry way', () => {
    const ferryGraph = { ...graph, highway: new Uint8Array([17, 5, 17, 5]), ferryWayDistanceM: new Map([[10, 20_000]]), blockedFerryWays: new Set([10]) };
    const profile = { ...DEFAULT_PROFILE, signalStopProbability: 0, signalPassSlowdownSeconds: 0, ascentLossSecondsPer100M: 0, ferrySpeedKmh: 100, maxFerryLegKm: 1000 };
    expect(packedAStar(ferryGraph, 0, 3, profile)).toEqual([0, 2, 3]);
  });
});
