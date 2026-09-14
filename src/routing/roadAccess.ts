import type { Coordinate, RouteCandidate } from '../types';
import { shapePoint, type PackedRoutingGraph } from './binary';

type RouteCoordinate = RouteCandidate['coordinates'][number];

const coordinateAtNode = (graph: PackedRoutingGraph, node: number): RouteCoordinate => [
  graph.lonE7[node] / 1e7,
  graph.latE7[node] / 1e7,
  graph.elevationsDm[node] === -32768 ? 0 : graph.elevationsDm[node] / 10,
];

const samePoint = (a: RouteCoordinate, b: RouteCoordinate) =>
  Math.abs(a[0] - b[0]) <= 1e-7 && Math.abs(a[1] - b[1]) <= 1e-7;

function edgeCoordinates(graph: PackedRoutingGraph, from: number, edge: number): RouteCoordinate[] {
  const coordinates = [coordinateAtNode(graph, from)];
  if (graph.shapeOffsets && graph.shapeView) {
    for (let point = graph.shapeOffsets[edge]; point < graph.shapeOffsets[edge + 1]; point += 1) {
      coordinates.push(shapePoint(graph, point));
    }
  }
  coordinates.push(coordinateAtNode(graph, graph.edgeTo[edge]));
  return coordinates;
}

function projectToSegment(point: Coordinate, from: RouteCoordinate, to: RouteCoordinate) {
  // Equirectangular coordinates are sufficiently accurate for a single road
  // segment and avoid treating one longitude degree as one latitude degree.
  const lonScale = Math.cos(point.lat * Math.PI / 180);
  const ax = (from[0] - point.lon) * lonScale;
  const ay = from[1] - point.lat;
  const bx = (to[0] - point.lon) * lonScale;
  const by = to[1] - point.lat;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const ratio = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
  const x = ax + dx * ratio;
  const y = ay + dy * ratio;
  return {
    distanceSquared: x * x + y * y,
    coordinate: [
      from[0] + (to[0] - from[0]) * ratio,
      from[1] + (to[1] - from[1]) * ratio,
      from[2] + (to[2] - from[2]) * ratio,
    ] as RouteCoordinate,
  };
}

export type RoadSnap = {
  /** Node from which graph routing starts, or at which graph routing ends. */
  node: number;
  /** Exact selected point plus the road-following partial edge geometry. */
  access: RouteCoordinate[];
  distanceSquared: number;
  snapDistanceM: number;
  accessDistanceM: number;
};

const segmentDistanceM = (a: RouteCoordinate, b: RouteCoordinate) => {
  const latScale = 111_320;
  const lonScale = latScale * Math.cos((a[1] + b[1]) / 2 * Math.PI / 180);
  return Math.hypot((b[0] - a[0]) * lonScale, (b[1] - a[1]) * latScale);
};

const polylineDistanceM = (coordinates: RouteCoordinate[]) => {
  let result = 0;
  for (let index = 1; index < coordinates.length; index += 1) result += segmentDistanceM(coordinates[index - 1], coordinates[index]);
  return result;
};

/**
 * Snap to road segments near the point before choosing the graph node. For a
 * start, access follows a directed edge from the projection to its target. For
 * a goal, it follows a directed edge from its source to the projection.
 */
export function nearestRoadSnaps(
  graph: PackedRoutingGraph,
  point: Coordinate,
  direction: 'start' | 'goal',
  limit = 8,
): RoadSnap[] {
  // Include every node in a geographic radius rather than a fixed number of
  // nearest nodes. In a dense city, hundreds of unrelated junctions can be
  // closer than the two ends of the street segment beneath the selected point.
  const nearbyNodes = (radiusM: number) => {
    const result: number[] = [];
    const latitudeRadius = radiusM / 111_320;
    const longitudeRadius = latitudeRadius / Math.max(0.2, Math.cos(point.lat * Math.PI / 180));
    for (let node = 0; node < graph.latE7.length; node += 1) {
      const lat = graph.latE7[node] / 1e7;
      const lon = graph.lonE7[node] / 1e7;
      if (Math.abs(lat - point.lat) <= latitudeRadius && Math.abs(lon - point.lon) <= longitudeRadius) result.push(node);
    }
    return result;
  };
  const find = (nodes: number[]) => {
    const byNode = new Map<number, RoadSnap>();
    for (const from of nodes) {
      for (let edge = graph.edgeOffsets[from]; edge < graph.edgeOffsets[from + 1]; edge += 1) {
        const highway = graph.highway[edge];
        if (highway < 1 || highway > 22 || highway === 20) continue;
        const coordinates = edgeCoordinates(graph, from, edge);
        for (let index = 0; index < coordinates.length - 1; index += 1) {
          const projected = projectToSegment(point, coordinates[index], coordinates[index + 1]);
          const node = direction === 'start' ? graph.edgeTo[edge] : from;
          const roadPart = direction === 'start'
            ? [projected.coordinate, ...coordinates.slice(index + 1)]
            : [...coordinates.slice(0, index + 1), projected.coordinate];
          const exact: RouteCoordinate = [point.lon, point.lat, projected.coordinate[2]];
          const access = direction === 'start'
            ? (samePoint(exact, roadPart[0]) ? roadPart : [exact, ...roadPart])
            : (samePoint(exact, roadPart.at(-1)!) ? roadPart : [...roadPart, exact]);
          const current = byNode.get(node);
          if (!current || projected.distanceSquared < current.distanceSquared) {
            byNode.set(node, {
              node,
              access,
              distanceSquared: projected.distanceSquared,
              snapDistanceM: Math.sqrt(projected.distanceSquared) * 111_320,
              accessDistanceM: polylineDistanceM(access),
            });
          }
        }
      }
    }
    return [...byNode.values()].sort((a, b) => a.distanceSquared - b.distanceSquared).slice(0, limit);
  };
  const local = find(nearbyNodes(1_500));
  return local.length ? local : find(nearbyNodes(5_000));
}
