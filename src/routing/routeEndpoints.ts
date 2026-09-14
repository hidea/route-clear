import type { Coordinate, RouteCandidate } from '../types';

const SAME_POINT_EPSILON = 1e-7;

const isSamePoint = (coordinate: RouteCandidate['coordinates'][number], point: Coordinate) =>
  Math.abs(coordinate[0] - point.lon) <= SAME_POINT_EPSILON
  && Math.abs(coordinate[1] - point.lat) <= SAME_POINT_EPSILON;

/**
 * Keep the graph-snapped path, but connect its visible/GPX endpoints to the
 * coordinates explicitly selected by the user. The graph currently routes
 * between nodes, so without these short access legs a route can appear to end
 * at the preceding junction even when the selected point lies on that road.
 */
export function connectRouteEndpoints(route: RouteCandidate, points: Coordinate[]): RouteCandidate {
  const start = points[0];
  const goal = points.at(-1);
  if (!start || !goal || route.coordinates.length === 0) return route;

  const coordinates = [...route.coordinates];
  if (!isSamePoint(coordinates[0], start)) {
    coordinates.unshift([start.lon, start.lat, coordinates[0][2]]);
  }
  if (!isSamePoint(coordinates.at(-1)!, goal)) {
    coordinates.push([goal.lon, goal.lat, coordinates.at(-1)![2]]);
  }

  return { ...route, coordinates };
}
