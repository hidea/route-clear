import type { RouteProfile } from '../types';
import type { PackedRoutingGraph } from './binary';

const radians = (value: number) => value * Math.PI / 180;
const distance = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const dLat = radians(bLat - aLat), dLon = radians(bLon - aLon);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(aLat)) * Math.cos(radians(bLat)) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
};
const bearing = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const y = Math.sin(radians(bLon - aLon)) * Math.cos(radians(bLat));
  const x = Math.cos(radians(aLat)) * Math.sin(radians(bLat)) - Math.sin(radians(aLat)) * Math.cos(radians(bLat)) * Math.cos(radians(bLon - aLon));
  return Math.atan2(y, x) * 180 / Math.PI;
};
const turnAngle = (graph: PackedRoutingGraph, previous: number, current: number, next: number) => {
  let incoming = bearing(graph.latE7[previous] / 1e7, graph.lonE7[previous] / 1e7, graph.latE7[current] / 1e7, graph.lonE7[current] / 1e7);
  let outgoing = bearing(graph.latE7[current] / 1e7, graph.lonE7[current] / 1e7, graph.latE7[next] / 1e7, graph.lonE7[next] / 1e7);
  for (let edge = graph.edgeOffsets[previous]; edge < graph.edgeOffsets[previous + 1]; edge += 1) if (graph.edgeTo[edge] === current) { incoming = graph.endBearing[edge] / 256 * 360; break; }
  for (let edge = graph.edgeOffsets[current]; edge < graph.edgeOffsets[current + 1]; edge += 1) if (graph.edgeTo[edge] === next) { outgoing = graph.startBearing[edge] / 256 * 360; break; }
  return ((outgoing - incoming + 540) % 360) - 180;
};

class Heap {
  private scores: number[] = [];
  private nodes: number[] = [];
  push(score: number, node: number) { let index = this.scores.length; this.scores.push(score); this.nodes.push(node); while (index > 0) { const parent = (index - 1) >> 1; if (this.scores[parent] <= score) break; this.scores[index] = this.scores[parent]; this.nodes[index] = this.nodes[parent]; index = parent; } this.scores[index] = score; this.nodes[index] = node; }
  pop() { if (this.nodes.length === 0) return undefined; const result = this.nodes[0], score = this.scores.pop()!, node = this.nodes.pop()!; if (this.nodes.length === 0) return result; let index = 0; for (;;) { const left = index * 2 + 1; if (left >= this.nodes.length) break; const right = left + 1; const child = right < this.nodes.length && this.scores[right] < this.scores[left] ? right : left; if (this.scores[child] >= score) break; this.scores[index] = this.scores[child]; this.nodes[index] = this.nodes[child]; index = child; } this.scores[index] = score; this.nodes[index] = node; return result; }
  get length() { return this.nodes.length; }
}

export function nearestPackedNode(graph: PackedRoutingGraph, point: { lat: number; lon: number }) {
  let best = 0, bestDistance = Infinity;
  for (let node = 0; node < graph.latE7.length; node += 1) {
    let backbone = false;
    for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) { const road = graph.highway[edge]; if ((road >= 1 && road <= 8) || road === 16 || road === 17) { backbone = true; break; } }
    if (!backbone) continue;
    const value = distance(point.lat, point.lon, graph.latE7[node] / 1e7, graph.lonE7[node] / 1e7);
    if (value < bestDistance) { bestDistance = value; best = node; }
  }
  return best;
}

export type EdgeLosses = { base: number; signals: number; stopSigns: number; narrowUrban: number; steepClimb: number; switchbacks: number; grade: number; ascentM: number };

export function packedEdgeLosses(graph: PackedRoutingGraph, from: number, edge: number, profile: RouteProfile): EdgeLosses {
  const target = graph.edgeTo[edge], distanceM = graph.distanceDm[edge] / 10;
  const fromElevation = graph.elevationsDm[from], toElevation = graph.elevationsDm[target];
  const elevationKnown = fromElevation !== -32768 && toElevation !== -32768;
  // A surface DEM follows the mountain above a tunnel, not the tunnel alignment.
  // Until tunnel-specific elevation profiles exist, exclude those false climbs.
  const elevationDeltaM = elevationKnown && !graph.tunnel[edge] ? (toElevation - fromElevation) / 10 : 0;
  const grade = distanceM === 0 ? 0 : elevationDeltaM / distanceM;
  const ascentM = graph.edgeAscentDm ? graph.edgeAscentDm[edge] / 10 : Math.max(0, elevationDeltaM);
  const surfaceFactor = graph.surface[edge] >= 7 ? 0.62 : graph.surface[edge] >= 5 ? 0.78 : 1;
  const speedKmh = graph.highway[edge] === 17 ? profile.ferrySpeedKmh : profile.cruiseSpeedKmh * surfaceFactor;
  const base = graph.highway[edge] === 20 ? profile.shinkansenTravelSeconds : distanceM / (speedKmh / 3.6);
  const signals = graph.flags[target] & 1 ? profile.signalStopProbability * (profile.signalAverageWaitSeconds + profile.signalDecelAccelLossSeconds) + (1 - profile.signalStopProbability) * profile.signalPassSlowdownSeconds : 0;
  const stopSigns = graph.flags[target] & 2 ? profile.stopSignLossSeconds : 0;
  const inferredNarrow = graph.widthDm[edge] >= 0 ? graph.widthDm[edge] < 35 : graph.lanes[edge] === 1 || [11, 12, 15, 18, 19].includes(graph.highway[edge]);
  const narrowUrban = inferredNarrow ? distanceM / 1000 * profile.narrowUrbanLossSecondsPerKm : 0;
  const steepClimb = ascentM / 100 * profile.ascentLossSecondsPer100M;
  const switchbacks = grade < -0.05 && graph.hairpins[edge] >= 3 ? distanceM / 1000 * profile.switchbackDescentLossSecondsPerKm : 0;
  return { base, signals, stopSigns, narrowUrban, steepClimb, switchbacks, grade, ascentM };
}

export function packedTurnAngle(graph: PackedRoutingGraph, previous: number, current: number, next: number) { return turnAngle(graph, previous, current, next); }
export function expectedRightTurnLoss(profile: RouteProfile) {
  const redLoss = profile.rightTurnCrosswalkSuccessProbability * profile.rightTurnCrosswalkSuccessLossSeconds
    + (1 - profile.rightTurnCrosswalkSuccessProbability) * profile.rightTurnCrosswalkMissLossSeconds;
  return profile.rightTurnArriveGreenProbability * profile.rightTurnTwoStageLossSeconds
    + (1 - profile.rightTurnArriveGreenProbability) * redLoss;
}

function restrictedTurn(graph: PackedRoutingGraph, previous: number, via: number, outgoingEdge: number) {
  if (!graph.turnRules) return false;
  if (graph.turnRuleNodes && !graph.turnRuleNodes.has(graph.nodeIds[via])) return false;
  let fromWay = -1;
  for (let edge = graph.edgeOffsets[previous]; edge < graph.edgeOffsets[previous + 1]; edge += 1) if (graph.edgeTo[edge] === via) { fromWay = graph.edgeWayIds[edge]; break; }
  if (fromWay < 0) return false;
  const rule = graph.turnRules.get(`${graph.nodeIds[via]}:${fromWay}`);
  if (!rule) return false;
  const toWay = graph.edgeWayIds[outgoingEdge];
  return rule.no.has(toWay) || (rule.only.size > 0 && !rule.only.has(toWay));
}

function incomingEdge(graph: PackedRoutingGraph, previous: number, current: number) {
  for (let edge = graph.edgeOffsets[previous]; edge < graph.edgeOffsets[previous + 1]; edge += 1) if (graph.edgeTo[edge] === current) return edge;
  return -1;
}

export function uncontrolledTurn(graph: PackedRoutingGraph, previous: number, current: number, outgoingEdge: number, profile: RouteProfile) {
  if (graph.flags[current] & 3) return { direction: 'straight' as const, seconds: 0 };
  const incoming = incomingEdge(graph, previous, current);
  if (incoming < 0 || graph.edgeWayIds[incoming] === graph.edgeWayIds[outgoingEdge]) return { direction: 'straight' as const, seconds: 0 };
  if (graph.highway[incoming] >= 17 || graph.highway[outgoingEdge] >= 17) return { direction: 'straight' as const, seconds: 0 };
  const angle = turnAngle(graph, previous, current, graph.edgeTo[outgoingEdge]);
  if (angle > 45) return { direction: 'right' as const, seconds: profile.uncontrolledRightTurnLossSeconds };
  if (angle < -45) return { direction: 'left' as const, seconds: profile.uncontrolledLeftTurnLossSeconds };
  return { direction: 'straight' as const, seconds: 0 };
}

export function packedAStar(graph: PackedRoutingGraph, start: number, goal: number, profile: RouteProfile, options: { avoidFerries?: boolean; avoidFerriesSouthOf?: number } = {}) {
  const costs = new Float64Array(graph.latE7.length); costs.fill(Infinity); costs[start] = 0;
  const previous = new Int32Array(graph.latE7.length); previous.fill(-1);
  const heap = new Heap(); heap.push(0, start);
  const goalLat = graph.latE7[goal] / 1e7, goalLon = graph.lonE7[goal] / 1e7, speed = profile.cruiseSpeedKmh / 3.6;
  while (heap.length) {
    const node = heap.pop()!; if (node === goal) break;
    for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
      if (graph.highway[edge] === 17 && graph.blockedFerryWays?.has(graph.edgeWayIds[edge])) continue;
      if (options.avoidFerries && graph.highway[edge] === 17) continue;
      if (options.avoidFerriesSouthOf !== undefined && graph.highway[edge] === 17 && graph.latE7[node] / 1e7 < options.avoidFerriesSouthOf) continue;
      if (graph.highway[edge] === 17 && (graph.ferryWayDistanceM.get(graph.edgeWayIds[edge]) ?? Infinity) > profile.maxFerryLegKm * 1000) continue;
      if (previous[node] >= 0 && restrictedTurn(graph, previous[node], node, edge)) continue;
      const target = graph.edgeTo[edge], losses = packedEdgeLosses(graph, node, edge, profile);
      let turnLoss = 0;
      if (previous[node] >= 0) {
        const incoming = incomingEdge(graph, previous[node], node);
        if (graph.highway[edge] === 17 && (incoming < 0 || graph.highway[incoming] !== 17)) turnLoss += profile.ferryBoardingLossSeconds;
        if (graph.highway[edge] === 20 && (incoming < 0 || graph.highway[incoming] !== 20)) turnLoss += profile.shinkansenTransferLossSeconds;
        const angle = turnAngle(graph, previous[node], node, target);
        if ((graph.flags[node] & 1) && angle > 45) turnLoss += expectedRightTurnLoss(profile);
        turnLoss += uncontrolledTurn(graph, previous[node], node, edge, profile).seconds;
      }
      const value = costs[node] + losses.base + losses.signals + losses.stopSigns + losses.narrowUrban + losses.steepClimb + losses.switchbacks + turnLoss;
      if (value >= costs[target]) continue;
      costs[target] = value; previous[target] = node;
      heap.push(value + distance(graph.latE7[target] / 1e7, graph.lonE7[target] / 1e7, goalLat, goalLon) / speed, target);
    }
  }
  if (!Number.isFinite(costs[goal])) return [];
  const path = [goal];
  for (let node = goal; node !== start;) { node = previous[node]; if (node < 0) return []; path.push(node); }
  return path.reverse();
}
