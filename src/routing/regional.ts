import type { Coordinate, RouteCandidate, RouteStats } from '../types';

export type RegionalTile = {
  id: string;
  bbox: [number, number, number, number];
  detail?: boolean;
};

export type RegionalSegment<T extends RegionalTile = RegionalTile> = {
  tile: T;
  start: Coordinate;
  end: Coordinate;
  startIndex: number;
  endIndex: number;
};

const contains = (bbox: RegionalTile['bbox'], point: Coordinate) =>
  point.lon >= bbox[0] && point.lat >= bbox[1] && point.lon <= bbox[2] && point.lat <= bbox[3];

const coordinate = ([lon, lat]: RouteCandidate['coordinates'][number]): Coordinate => ({ lat, lon });

export function planRegionalSegments<T extends RegionalTile>(
  coordinates: RouteCandidate['coordinates'],
  tiles: T[],
): RegionalSegment<T>[] {
  if (coordinates.length < 2) return [];
  const detailTiles = tiles.filter((tile) => tile.detail !== false);
  const segments: RegionalSegment<T>[] = [];
  let startIndex = 0;
  let current: T | undefined;

  for (let index = 0; index < coordinates.length; index += 1) {
    const point = coordinate(coordinates[index]);
    const eligible = detailTiles.filter((tile) => contains(tile.bbox, point));
    if (!eligible.length) return [];
    const remaining = (tile: T) => {
      let count = 0;
      for (let lookahead = index; lookahead < coordinates.length && contains(tile.bbox, coordinate(coordinates[lookahead])); lookahead += 1) count += 1;
      return count;
    };
    const currentRemaining = current && eligible.includes(current) ? remaining(current) : -1;
    const alternative = eligible.filter((tile) => tile !== current).sort((a, b) => remaining(b) - remaining(a))[0];
    const next = alternative && remaining(alternative) > currentRemaining ? alternative : eligible.includes(current!) ? current : alternative;
    if (!next) return [];
    if (next === current) continue;
    if (current && index > startIndex) {
      segments.push({ tile: current, start: coordinate(coordinates[startIndex]), end: point, startIndex, endIndex: index });
      startIndex = index;
    }
    current = next;
  }

  if (current && startIndex < coordinates.length - 1) {
    segments.push({ tile: current, start: coordinate(coordinates[startIndex]), end: coordinate(coordinates.at(-1)!), startIndex, endIndex: coordinates.length - 1 });
  }
  return segments;
}

const numericStats: Array<Exclude<keyof RouteStats, 'losses'>> = [
  'distanceM', 'cyclingDistanceM', 'ferryDistanceM', 'trainDistanceM', 'durationS', 'lossS', 'ascentM',
  'signals', 'signalRightTurns', 'uncontrolledRightTurns', 'uncontrolledLeftTurns', 'stopSigns',
  'steepClimbM', 'switchbackDescentM', 'narrowUrbanM',
];

export function mergeRegionalCandidates(parts: RouteCandidate[], id: string, name: string): RouteCandidate {
  const stats = Object.fromEntries(numericStats.map((key) => [key, 0])) as unknown as RouteStats;
  stats.losses = {};
  const coordinates: RouteCandidate['coordinates'] = [];
  for (const part of parts) {
    coordinates.push(...(coordinates.length ? part.coordinates.slice(1) : part.coordinates));
    for (const key of numericStats) stats[key] += part.stats[key];
    for (const [key, value] of Object.entries(part.stats.losses)) stats.losses[key] = (stats.losses[key] ?? 0) + value;
  }
  return { id, name, coordinates, stats };
}
