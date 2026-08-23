import { describe, expect, it } from 'vitest';
import { mergeRegionalCandidates, planRegionalSegments, type RegionalTile } from './regional';
import type { RouteCandidate, RouteStats } from '../types';

const tiles: RegionalTile[] = [
  { id: 'west', bbox: [0, 0, 6, 10], detail: true },
  { id: 'east', bbox: [4, 0, 10, 10], detail: true },
];

describe('planRegionalSegments', () => {
  it('現在の地域を重複範囲の出口まで維持して地方区間へ分割する', () => {
    const coordinates: RouteCandidate['coordinates'] = Array.from({ length: 11 }, (_, lon) => [lon, 5, 0]);
    expect(planRegionalSegments(coordinates, tiles)).toEqual([
      { tile: tiles[0], start: { lat: 5, lon: 0 }, end: { lat: 5, lon: 7 }, startIndex: 0, endIndex: 7 },
      { tile: tiles[1], start: { lat: 5, lon: 7 }, end: { lat: 5, lon: 10 }, startIndex: 7, endIndex: 10 },
    ]);
  });

  it('詳細グラフで覆えない地点があれば空配列を返す', () => {
    expect(planRegionalSegments([[0, 5, 0], [20, 5, 0]], tiles)).toEqual([]);
  });
});

const stats = (distanceM: number, signals: number, signalLoss: number): RouteStats => ({
  distanceM, cyclingDistanceM: distanceM, ferryDistanceM: 0, trainDistanceM: 0, durationS: distanceM + signalLoss,
  lossS: signalLoss, ascentM: 0, signals, signalRightTurns: 0, uncontrolledRightTurns: 0, uncontrolledLeftTurns: 0,
  stopSigns: 0, steepClimbM: 0, switchbackDescentM: 0, narrowUrbanM: 0, losses: { signals: signalLoss },
});

describe('mergeRegionalCandidates', () => {
  it('重複する境界座標を除いて統計を合算する', () => {
    const parts: RouteCandidate[] = [
      { id: 'a', name: 'a', coordinates: [[0, 0, 0], [1, 0, 0]], stats: stats(100, 1, 10) },
      { id: 'b', name: 'b', coordinates: [[1, 0, 0], [2, 0, 0]], stats: stats(200, 2, 20) },
    ];
    const merged = mergeRegionalCandidates(parts, 'all', '詳細');
    expect(merged.coordinates).toEqual([[0, 0, 0], [1, 0, 0], [2, 0, 0]]);
    expect(merged.stats.distanceM).toBe(300);
    expect(merged.stats.signals).toBe(3);
    expect(merged.stats.losses.signals).toBe(30);
  });
});
