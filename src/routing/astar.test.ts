import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE } from '../types';
import { aStar, edgeCost, nearestNode } from './astar';
import type { RoutingGraph } from './graph';

const graph: RoutingGraph = {
  schemaVersion: 1,
  nodes: [
    { id: 1, lat: 35, lon: 135, signal: false, stop: false },
    { id: 2, lat: 35, lon: 135.01, signal: true, stop: false },
    { id: 3, lat: 35.01, lon: 135, signal: false, stop: false },
    { id: 4, lat: 35.01, lon: 135.01, signal: false, stop: false },
  ],
  edges: [
    { from: 0, to: 1, distanceM: 1_000, wayId: 1, highway: 'primary' },
    { from: 1, to: 3, distanceM: 1_000, wayId: 1, highway: 'primary' },
    { from: 0, to: 2, distanceM: 1_050, wayId: 2, highway: 'secondary' },
    { from: 2, to: 3, distanceM: 1_050, wayId: 2, highway: 'secondary' },
  ],
};

describe('routing', () => {
  it('snaps to the nearest graph node', () => expect(nearestNode(graph, { lat: 35.009, lon: 135.001 })).toBe(2));
  it('uses expected signal loss in edge cost', () => {
    const withoutSignal = edgeCost(graph.edges[0], { ...graph.nodes[1], signal: false }, DEFAULT_PROFILE);
    const withSignal = edgeCost(graph.edges[0], graph.nodes[1], DEFAULT_PROFILE);
    expect(withSignal - withoutSignal).toBeCloseTo(17.2);
  });
  it('avoids a signal when its expected loss makes the alternate route better', () => {
    const profile = { ...DEFAULT_PROFILE, signalAverageWaitSeconds: 300 };
    expect(aStar(graph, 0, 3, profile)).toEqual([0, 2, 3]);
  });
  it('treats cycleways as 3 km/h walking links when configured', () => {
    const cyclewayGraph = { ...graph, nodes: graph.nodes.map((node) => ({ ...node, signal: false })), edges: graph.edges.map((edge, index) => ({ ...edge, highway: index < 2 ? 'cycleway' : edge.highway })) };
    expect(edgeCost(cyclewayGraph.edges[0], cyclewayGraph.nodes[1], { ...DEFAULT_PROFILE, cyclewaysAsWalking: true })).toBeCloseTo(1000 / (3 / 3.6));
    expect(aStar(cyclewayGraph, 0, 3, { ...DEFAULT_PROFILE, cyclewaysAsWalking: true })).toEqual([0, 2, 3]);
  });
});
