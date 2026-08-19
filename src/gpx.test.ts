import { describe, expect, it } from 'vitest';
import { createGpx } from './gpx';
import type { RouteCandidate } from './types';

const route: RouteCandidate = {
  id: 'test', name: '佐多岬 & 宗谷岬', coordinates: [[130.659, 31.001, 12.3], [141.936, 45.523, 4.1]],
  stats: { distanceM: 1, cyclingDistanceM: 1, ferryDistanceM: 0, trainDistanceM: 0, durationS: 1, lossS: 0, ascentM: 0, signals: 0, signalRightTurns: 0, uncontrolledRightTurns: 0, uncontrolledLeftTurns: 0, stopSigns: 0, steepClimbM: 0, switchbackDescentM: 0, narrowUrbanM: 0, losses: {} },
};

describe('createGpx', () => {
  it('creates GPX 1.1 with elevations and escaped names', () => {
    const xml = createGpx(route, [{ lat: 31.001, lon: 130.659 }, { lat: 45.523, lon: 141.936 }]);
    expect(xml).toContain('version="1.1"');
    expect(xml).toContain('佐多岬 &amp; 宗谷岬');
    expect(xml).toContain('<ele>12.3</ele>');
    expect(xml).toContain('<name>Start</name>');
    expect(xml).toContain('<name>Goal</name>');
  });
});
