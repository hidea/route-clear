import type { Coordinate } from './types';

// A coarse coastline-following polygon used only to decide whether the special
// Kyushu-to-Honshu alternatives should be generated. It deliberately excludes
// western Shikoku and the Kii Peninsula, which overlap Kyushu's latitude range.
const KYUSHU_MAIN_ISLAND: Array<[number, number]> = [
  [129.30, 33.30],
  [129.55, 33.95],
  [130.35, 34.20],
  [131.10, 34.05],
  [131.75, 33.70],
  [132.15, 32.75],
  [131.45, 31.35],
  [130.75, 30.90],
  [129.80, 31.00],
  [129.15, 32.25],
];

export function isOnKyushu(point: Coordinate): boolean {
  let inside = false;
  for (let current = 0, previous = KYUSHU_MAIN_ISLAND.length - 1; current < KYUSHU_MAIN_ISLAND.length; previous = current++) {
    const [currentLon, currentLat] = KYUSHU_MAIN_ISLAND[current];
    const [previousLon, previousLat] = KYUSHU_MAIN_ISLAND[previous];
    const crossesLatitude = (currentLat > point.lat) !== (previousLat > point.lat);
    const boundaryLon = (previousLon - currentLon) * (point.lat - currentLat) / (previousLat - currentLat) + currentLon;
    if (crossesLatitude && point.lon < boundaryLon) inside = !inside;
  }
  return inside;
}
