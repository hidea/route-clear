import { describe, expect, it } from 'vitest';
import type { RouteCandidate } from '../types';
import { connectRouteEndpoints } from './routeEndpoints';

const route = {
  id: 'route',
  name: 'route',
  coordinates: [[139.9065, 35.6735, 4], [139.8654, 35.6634, 7]],
  stats: {},
} as RouteCandidate;

describe('connectRouteEndpoints', () => {
  it('connects a node-snapped route to the exact requested start and goal', () => {
    const connected = connectRouteEndpoints(route, [
      { lat: 35.6738, lon: 139.9068 },
      { lat: 35.663, lon: 139.865 },
    ]);

    expect(connected.coordinates[0]).toEqual([139.9068, 35.6738, 4]);
    expect(connected.coordinates.at(-1)).toEqual([139.865, 35.663, 7]);
    expect(connected.coordinates).toHaveLength(4);
    expect(route.coordinates).toHaveLength(2);
  });

  it('does not duplicate endpoints that already match', () => {
    const connected = connectRouteEndpoints(route, [
      { lat: 35.6735, lon: 139.9065 },
      { lat: 35.6634, lon: 139.8654 },
    ]);

    expect(connected.coordinates).toHaveLength(2);
  });
});
