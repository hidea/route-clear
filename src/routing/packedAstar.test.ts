import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE } from '../types';
import type { PackedRoutingGraph } from './binary';
import { expectedRightTurnLoss, packedAStar, packedEdgeLosses, uncontrolledTurn } from './packedAstar';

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
  it('models correlated green and red right-turn outcomes', () => expect(expectedRightTurnLoss(DEFAULT_PROFILE)).toBeCloseTo(15.45));
  it('adds deceleration loss to an uncontrolled turn on a different way', () => {
    const turnGraph = {
      ...graph,
      flags: new Uint8Array(4),
      edgeTo: new Uint32Array([1, 2]), edgeWayIds: new Float64Array([10, 20]),
      highway: new Uint8Array([3, 3]), startBearing: new Uint8Array([0, 64]), endBearing: new Uint8Array([0, 64]),
      edgeOffsets: new Uint32Array([0, 1, 2, 2, 2]),
    };
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE)).toEqual({ direction: 'right', seconds: 6 });
    turnGraph.flags[1] = 1;
    expect(uncontrolledTurn(turnGraph, 0, 1, 1, DEFAULT_PROFILE).seconds).toBe(0);
  });
  it('uses the ascent per 100m coefficient', () => expect(packedEdgeLosses(graph, 0, 0, DEFAULT_PROFILE).steepClimb).toBeCloseTo(168));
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
  it('always rejects a suspended ferry way', () => {
    const ferryGraph = { ...graph, highway: new Uint8Array([17, 5, 17, 5]), ferryWayDistanceM: new Map([[10, 20_000]]), blockedFerryWays: new Set([10]) };
    const profile = { ...DEFAULT_PROFILE, signalStopProbability: 0, signalPassSlowdownSeconds: 0, ascentLossSecondsPer100M: 0, ferrySpeedKmh: 100, maxFerryLegKm: 1000 };
    expect(packedAStar(ferryGraph, 0, 3, profile)).toEqual([0, 2, 3]);
  });
});
