import type { RouteProfile } from '../types';
import type { GraphEdge, GraphNode, RoutingGraph } from './graph';

const toRad = (value: number) => value * Math.PI / 180;

export function geoDistance(a: Pick<GraphNode, 'lat' | 'lon'>, b: Pick<GraphNode, 'lat' | 'lon'>): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function roadSpeedKmh(edge: GraphEdge, profile: RouteProfile): number {
  if (profile.cyclewaysAsWalking && edge.highway === 'cycleway') return 3;
  const roadLimit: Record<string, number> = {
    cycleway: 32, primary: 31, secondary: 30, tertiary: 29, unclassified: 27,
    residential: 24, living_street: 18, service: 20, track: 17, path: 16,
  };
  let speed = Math.min(profile.cruiseSpeedKmh, roadLimit[edge.highway] ?? 24);
  if (edge.surface && !['asphalt', 'concrete', 'paved'].includes(edge.surface)) speed *= 0.72;
  if (edge.widthM !== undefined && edge.widthM < 3.5) speed *= 0.82;
  return Math.max(6, speed);
}

export function edgeCost(edge: GraphEdge, target: GraphNode, profile: RouteProfile): number {
  const travel = edge.distanceM / (roadSpeedKmh(edge, profile) / 3.6);
  const signalLoss = target.signal
    ? profile.signalStopProbability * (profile.signalAverageWaitSeconds + profile.signalDecelAccelLossSeconds)
      + (1 - profile.signalStopProbability) * profile.signalPassSlowdownSeconds
    : 0;
  const stopLoss = target.stop ? profile.stopSignLossSeconds : 0;
  const narrowLoss = edge.widthM !== undefined && edge.widthM < 3.5
    ? edge.distanceM / 1000 * profile.narrowUrbanLossSecondsPerKm
    : 0;
  return travel + signalLoss + stopLoss + narrowLoss;
}

class MinHeap {
  private values: Array<[number, number]> = [];
  push(item: [number, number]) {
    this.values.push(item);
    let index = this.values.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.values[parent][0] <= item[0]) break;
      this.values[index] = this.values[parent]; index = parent;
    }
    this.values[index] = item;
  }
  pop(): [number, number] | undefined {
    const first = this.values[0];
    const last = this.values.pop();
    if (!last || this.values.length === 0) return first;
    let index = 0;
    while (true) {
      const left = index * 2 + 1; const right = left + 1;
      if (left >= this.values.length) break;
      const child = right < this.values.length && this.values[right][0] < this.values[left][0] ? right : left;
      if (this.values[child][0] >= last[0]) break;
      this.values[index] = this.values[child]; index = child;
    }
    this.values[index] = last;
    return first;
  }
  get length() { return this.values.length; }
}

export function nearestNode(graph: RoutingGraph, point: { lat: number; lon: number }): number {
  let best = -1; let bestDistance = Number.POSITIVE_INFINITY;
  graph.nodes.forEach((node, index) => {
    const value = geoDistance(node, point);
    if (value < bestDistance) { best = index; bestDistance = value; }
  });
  return best;
}

export function aStar(graph: RoutingGraph, start: number, goal: number, profile: RouteProfile): number[] {
  const adjacency: GraphEdge[][] = Array.from({ length: graph.nodes.length }, () => []);
  graph.edges.forEach((edge) => adjacency[edge.from]?.push(edge));
  const cost = new Float64Array(graph.nodes.length); cost.fill(Number.POSITIVE_INFINITY); cost[start] = 0;
  const previous = new Int32Array(graph.nodes.length); previous.fill(-1);
  const queue = new MinHeap(); queue.push([0, start]);
  const maxSpeedMps = Math.max(profile.cruiseSpeedKmh, 1) / 3.6;

  while (queue.length) {
    const [, current] = queue.pop()!;
    if (current === goal) break;
    for (const edge of adjacency[current]) {
      const candidate = cost[current] + edgeCost(edge, graph.nodes[edge.to], profile);
      if (candidate >= cost[edge.to]) continue;
      cost[edge.to] = candidate; previous[edge.to] = current;
      const heuristic = geoDistance(graph.nodes[edge.to], graph.nodes[goal]) / maxSpeedMps;
      queue.push([candidate + heuristic, edge.to]);
    }
  }
  if (!Number.isFinite(cost[goal])) return [];
  const path = [goal];
  for (let node = goal; node !== start;) { node = previous[node]; if (node < 0) return []; path.push(node); }
  return path.reverse();
}
