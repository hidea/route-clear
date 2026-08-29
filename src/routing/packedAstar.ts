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

export function nearestPackedNodes(graph: PackedRoutingGraph, point: { lat: number; lon: number }, limit = 1, includeLocal = false) {
  const best: Array<{ node: number; distanceM: number }> = [];
  for (let node = 0; node < graph.latE7.length; node += 1) {
    let eligible = false;
    for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
      const road = graph.highway[edge];
      if (includeLocal ? road >= 1 && road <= 22 : (road >= 1 && road <= 8) || road === 16 || road === 17) { eligible = true; break; }
    }
    if (!eligible) continue;
    const value = distance(point.lat, point.lon, graph.latE7[node] / 1e7, graph.lonE7[node] / 1e7);
    if (best.length < limit || value < best.at(-1)!.distanceM) {
      best.push({ node, distanceM: value });
      best.sort((a, b) => a.distanceM - b.distanceM);
      if (best.length > limit) best.pop();
    }
  }
  return best.map((candidate) => candidate.node);
}

export function nearestPackedNode(graph: PackedRoutingGraph, point: { lat: number; lon: number }, includeLocal = false) {
  return nearestPackedNodes(graph, point, 1, includeLocal)[0] ?? 0;
}

export type EdgeLosses = { base: number; signals: number; stopSigns: number; narrowUrban: number; steepClimb: number; switchbacks: number; grade: number; ascentM: number };

const urbanSpeedFactor = (highway: number) => {
  if (highway === 1 || highway === 2) return 0.96;
  if (highway === 3 || highway === 4) return 0.94;
  if (highway === 5 || highway === 6) return 0.92;
  if (highway === 7 || highway === 8) return 0.88;
  if (highway === 9 || highway === 13) return 0.78;
  if (highway === 10) return 0.74;
  if (highway === 11) return 0.65;
  if (highway === 12) return 0.56;
  return 1;
};

export function packedEdgeLosses(graph: PackedRoutingGraph, from: number, edge: number, profile: RouteProfile, signalStopProbability = profile.signalStopProbability): EdgeLosses {
  const target = graph.edgeTo[edge], distanceM = graph.distanceDm[edge] / 10;
  const fromElevation = graph.elevationsDm[from], toElevation = graph.elevationsDm[target];
  const elevationKnown = fromElevation !== -32768 && toElevation !== -32768;
  // A surface DEM follows the mountain above a tunnel, not the tunnel alignment.
  // Until tunnel-specific elevation profiles exist, exclude those false climbs.
  const elevationDeltaM = elevationKnown && !graph.tunnel[edge] ? (toElevation - fromElevation) / 10 : 0;
  const grade = distanceM === 0 ? 0 : elevationDeltaM / distanceM;
  const ascentM = graph.edgeAscentDm ? graph.edgeAscentDm[edge] / 10 : Math.max(0, elevationDeltaM);
  const pedestrianFactor = graph.highway[edge] === 18 || graph.highway[edge] === 19 ? 0.6 : 1;
  const urbanRoadSpeedKmh = profile.cruiseSpeedKmh * pedestrianFactor * (graph.urban?.[edge] ? urbanSpeedFactor(graph.highway[edge]) : 1);
  const roadSpeedKmh = (graph.highway[edge] === 16 && profile.cyclewaysAsWalking) || graph.highway[edge] === 21 || graph.highway[edge] === 22 || (graph.highway[edge] === 15 && graph.surface[edge] === 0)
    ? 3
    : graph.surface[edge] >= 7 || (graph.highway[edge] === 14 && graph.surface[edge] === 0)
      ? Math.min(urbanRoadSpeedKmh, profile.grade3OrWorseSpeedKmh)
    : graph.surface[edge] >= 5
      ? Math.min(urbanRoadSpeedKmh, profile.grade2SpeedKmh)
      : urbanRoadSpeedKmh;
  const speedKmh = graph.highway[edge] === 17 ? profile.ferrySpeedKmh : roadSpeedKmh;
  const base = graph.highway[edge] === 20 ? profile.shinkansenTravelSeconds : distanceM / (speedKmh / 3.6);
  const signals = graph.flags[target] & 1 ? signalStopProbability * (profile.signalAverageWaitSeconds + profile.signalDecelAccelLossSeconds) + (1 - signalStopProbability) * profile.signalPassSlowdownSeconds : 0;
  const stopSigns = graph.flags[target] & 2 ? profile.stopSignLossSeconds : 0;
  const inferredNarrow = graph.widthDm[edge] >= 0 ? graph.widthDm[edge] < 35 : graph.lanes[edge] === 1 || [11, 12, 15, 18, 19, 21, 22].includes(graph.highway[edge]);
  const narrowUrban = inferredNarrow ? distanceM / 1000 * profile.narrowUrbanLossSecondsPerKm : 0;
  const ascentSpeedFactor = graph.highway[edge] === 17 || graph.highway[edge] === 20
    ? 1
    : profile.cruiseSpeedKmh / roadSpeedKmh;
  const steepClimb = ascentM / 100 * profile.ascentLossSecondsPer100M * ascentSpeedFactor;
  const switchbacks = grade < -0.05 && graph.hairpins[edge] >= 3 ? distanceM / 1000 * profile.switchbackDescentLossSecondsPerKm : 0;
  return { base, signals, stopSigns, narrowUrban, steepClimb, switchbacks, grade, ascentM };
}

const roadPriority = (highway: number) => {
  if (highway === 1 || highway === 2) return 0;
  if (highway === 3 || highway === 4) return 1;
  if (highway === 5 || highway === 6) return 2;
  if (highway === 7 || highway === 8) return 3;
  if (highway === 9 || highway === 16) return 4;
  if (highway >= 10 && highway <= 13) return 5;
  if ((highway >= 14 && highway <= 19) || highway === 21 || highway === 22) return 6;
  return undefined;
};

export type SignalClusterState = { count: number; distanceM: number };

const SIGNAL_CLUSTER_MAX_DISTANCE_M = 45;

function hasIntermediateRoadBranch(graph: PackedRoutingGraph, previous: number, current: number, selectedEdge: number) {
  for (let edge = graph.edgeOffsets[current]; edge < graph.edgeOffsets[current + 1]; edge += 1) {
    if (edge === selectedEdge || graph.edgeTo[edge] === previous) continue;
    if (roadPriority(graph.highway[edge]) !== undefined) return true;
  }
  return false;
}

export function advanceSignalCluster(
  graph: PackedRoutingGraph,
  previous: number,
  current: number,
  edge: number,
  state: SignalClusterState,
  incomingEdgeOverride = -1,
) {
  let next = { ...state };
  if (previous >= 0) {
    const incoming = incomingEdgeOverride >= 0 ? incomingEdgeOverride : incomingEdge(graph, previous, current);
    const sameOsmWay = incoming >= 0 && graph.edgeWayIds[incoming] === graph.edgeWayIds[edge];
    const followsIntersectionCorridor = sameOsmWay && Math.abs(packedEdgeTurnAngle(graph, incoming, edge)) <= 30;
    const intermediateBranch = !(graph.flags[current] & 1) && hasIntermediateRoadBranch(graph, previous, current, edge);
    if (!followsIntersectionCorridor || intermediateBranch) next = { count: 0, distanceM: 0 };
  }
  next.distanceM += graph.distanceDm[edge] / 10;
  const target = graph.edgeTo[edge];
  if (!(graph.flags[target] & 1)) {
    if (next.distanceM > SIGNAL_CLUSTER_MAX_DISTANCE_M) next = { count: 0, distanceM: 0 };
    return { factor: 1, state: next };
  }
  const clustered = next.count > 0 && next.distanceM <= SIGNAL_CLUSTER_MAX_DISTANCE_M;
  return { factor: clustered ? 0 : 1, state: { count: clustered ? next.count + 1 : 1, distanceM: 0 } };
}

export function packedSignalStopProbability(graph: PackedRoutingGraph, incomingEdge: number, profile: RouteProfile) {
  const node = graph.edgeTo[incomingEdge];
  if (!(graph.flags[node] & 1)) return 0;
  const incomingPriority = roadPriority(graph.highway[incomingEdge]);
  if (incomingPriority === undefined) return profile.signalStopProbability;
  let competingPriority: number | undefined;
  for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
    if (graph.edgeWayIds[edge] === graph.edgeWayIds[incomingEdge]) continue;
    const priority = roadPriority(graph.highway[edge]);
    if (priority !== undefined && (competingPriority === undefined || priority < competingPriority)) competingPriority = priority;
  }
  if (competingPriority === undefined || competingPriority === incomingPriority) return profile.signalStopProbability;
  const adjustment = incomingPriority < competingPriority ? -0.15 : 0;
  return Math.min(1, Math.max(0, profile.signalStopProbability + adjustment));
}

export function packedTurnAngle(graph: PackedRoutingGraph, previous: number, current: number, next: number) { return turnAngle(graph, previous, current, next); }
export function packedEdgeTurnAngle(graph: PackedRoutingGraph, incomingEdge: number, outgoingEdge: number) {
  const incoming = graph.endBearing[incomingEdge] / 256 * 360;
  const outgoing = graph.startBearing[outgoingEdge] / 256 * 360;
  return ((outgoing - incoming + 540) % 360) - 180;
}
export function expectedRightTurnLoss(profile: RouteProfile) {
  const redLoss = profile.rightTurnCrosswalkSuccessProbability * profile.rightTurnCrosswalkSuccessLossSeconds
    + (1 - profile.rightTurnCrosswalkSuccessProbability) * profile.rightTurnCrosswalkMissLossSeconds;
  return profile.rightTurnArriveGreenProbability * profile.rightTurnTwoStageLossSeconds
    + (1 - profile.rightTurnArriveGreenProbability) * redLoss;
}

function restrictedTurn(graph: PackedRoutingGraph, via: number, incoming: number, outgoingEdge: number) {
  if (!graph.turnRules) return false;
  if (graph.turnRuleNodes && !graph.turnRuleNodes.has(graph.nodeIds[via])) return false;
  if (incoming < 0) return false;
  const fromWay = graph.edgeWayIds[incoming];
  const rule = graph.turnRules.get(`${graph.nodeIds[via]}:${fromWay}`);
  if (!rule) return false;
  const toWay = graph.edgeWayIds[outgoingEdge];
  return rule.no.has(toWay) || (rule.only.size > 0 && !rule.only.has(toWay));
}

function incomingEdge(graph: PackedRoutingGraph, previous: number, current: number) {
  for (let edge = graph.edgeOffsets[previous]; edge < graph.edgeOffsets[previous + 1]; edge += 1) if (graph.edgeTo[edge] === current) return edge;
  return -1;
}

function junctionHasStraightExit(graph: PackedRoutingGraph, current: number, incoming: number) {
  for (let edge = graph.edgeOffsets[current]; edge < graph.edgeOffsets[current + 1]; edge += 1) {
    if (Math.abs(packedEdgeTurnAngle(graph, incoming, edge)) <= 35) return true;
  }
  return false;
}

function hasBranchInAngleRange(graph: PackedRoutingGraph, current: number, incoming: number, excludedEdge: number, min: number, max: number) {
  for (let edge = graph.edgeOffsets[current]; edge < graph.edgeOffsets[current + 1]; edge += 1) {
    if (edge === excludedEdge || graph.edgeWayIds[edge] === graph.edgeWayIds[incoming]) continue;
    const angle = packedEdgeTurnAngle(graph, incoming, edge);
    if (angle >= min && angle <= max) return true;
  }
  return false;
}

function crossesMajorRoadInUrbanArea(graph: PackedRoutingGraph, current: number, incoming: number, outgoing: number) {
  if (!graph.urban?.[incoming] && !graph.urban?.[outgoing]) return false;
  const incomingPriority = roadPriority(graph.highway[incoming]);
  const outgoingPriority = roadPriority(graph.highway[outgoing]);
  if (incomingPriority === undefined || outgoingPriority === undefined) return false;
  for (let edge = graph.edgeOffsets[current]; edge < graph.edgeOffsets[current + 1]; edge += 1) {
    if (edge === outgoing || graph.edgeWayIds[edge] === graph.edgeWayIds[incoming]) continue;
    const priority = roadPriority(graph.highway[edge]);
    if (priority !== undefined && priority <= 3 && priority < incomingPriority && priority < outgoingPriority) return true;
  }
  return false;
}

export function uncontrolledTurn(graph: PackedRoutingGraph, previous: number, current: number, outgoingEdge: number, profile: RouteProfile, incomingEdgeOverride = -1) {
  if (graph.flags[current] & 2) return { direction: 'straight' as const, seconds: 0 };
  const incoming = incomingEdgeOverride >= 0 ? incomingEdgeOverride : incomingEdge(graph, previous, current);
  if (incoming < 0) return { direction: 'straight' as const, seconds: 0 };
  if (graph.highway[incoming] >= 17 || graph.highway[outgoingEdge] >= 17) return { direction: 'straight' as const, seconds: 0 };
  const sameWay = graph.edgeWayIds[incoming] === graph.edgeWayIds[outgoingEdge];
  const angle = packedEdgeTurnAngle(graph, incoming, outgoingEdge);
  if (angle > 45) return sameWay || graph.flags[current] & 1
    ? { direction: 'straight' as const, seconds: 0 }
    : { direction: 'right' as const, seconds: junctionHasStraightExit(graph, current, incoming)
      ? profile.uncontrolledRightTurnLossSeconds + (roadPriority(graph.highway[outgoingEdge])! <= 3
        && roadPriority(graph.highway[outgoingEdge])! < roadPriority(graph.highway[incoming])! ? profile.majorRoadRightTurnAdditionalLossSeconds : 0)
      : profile.tJunctionTurnLossSeconds };
  if (angle < -45) {
    if (sameWay) return { direction: 'straight' as const, seconds: 0 };
    if (graph.flags[current] & 1) return { direction: 'left' as const, seconds: profile.signalLeftTurnLossSeconds };
    return { direction: 'left' as const, seconds: junctionHasStraightExit(graph, current, incoming) ? profile.uncontrolledLeftTurnLossSeconds : profile.tJunctionTurnLossSeconds };
  }
  if ((graph.flags[current] & 1) && angle > 10
    && hasBranchInAngleRange(graph, current, incoming, outgoingEdge, -45, -10)) {
    return { direction: 'straight' as const, seconds: profile.signalYRightBranchLossSeconds };
  }
  if (!(graph.flags[current] & 1) && Math.abs(angle) <= 45
    && crossesMajorRoadInUrbanArea(graph, current, incoming, outgoingEdge)) {
    return { direction: 'straight' as const, seconds: profile.majorRoadCrossingLossSeconds };
  }
  return { direction: 'straight' as const, seconds: 0 };
}

export type PackedPath = { nodes: number[]; edges: number[] };
type PackedRouteOptions = { avoidFerries?: boolean; avoidFerriesSouthOf?: number };

const packedEdgeAllowed = (graph: PackedRoutingGraph, node: number, edge: number, profile: RouteProfile, options: PackedRouteOptions) => {
  if (graph.highway[edge] !== 17) return true;
  if (graph.blockedFerryWays?.has(graph.edgeWayIds[edge]) || options.avoidFerries) return false;
  if (options.avoidFerriesSouthOf !== undefined && graph.latE7[node] / 1e7 < options.avoidFerriesSouthOf) return false;
  return (graph.ferryWayDistanceM.get(graph.edgeWayIds[edge]) ?? Infinity) <= profile.maxFerryLegKm * 1000;
};

export function packedHasConnection(graph: PackedRoutingGraph, starts: number[], goals: number[], profile: RouteProfile, options: PackedRouteOptions = {}) {
  const goalSet = new Set(goals);
  const seen = new Uint8Array(graph.latE7.length);
  const queue = new Uint32Array(graph.latE7.length);
  let head = 0, tail = 0;
  for (const start of starts) if (!seen[start]) { seen[start] = 1; queue[tail++] = start; }
  while (head < tail) {
    const node = queue[head++];
    if (goalSet.has(node)) return true;
    for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
      if (!packedEdgeAllowed(graph, node, edge, profile, options)) continue;
      const target = graph.edgeTo[edge];
      if (!seen[target]) { seen[target] = 1; queue[tail++] = target; }
    }
  }
  return false;
}

export function packedAStarDetailed(graph: PackedRoutingGraph, start: number, goal: number, profile: RouteProfile, options: PackedRouteOptions = {}, skipRestrictionFastPath = false): PackedPath {
  if (!skipRestrictionFastPath && graph.turnRules?.size) {
    const unrestricted = packedAStarDetailed(graph, start, goal, profile, options, true);
    const respectsRestrictions = unrestricted.edges.every((edge, index) => index === 0
      || !restrictedTurn(graph, unrestricted.nodes[index], unrestricted.edges[index - 1], edge));
    if (unrestricted.nodes.length && respectsRestrictions) return unrestricted;
  }
  const costs = new Float64Array(graph.latE7.length); costs.fill(Infinity); costs[start] = 0;
  const previous = new Int32Array(graph.latE7.length); previous.fill(-1);
  const previousEdge = new Int32Array(graph.latE7.length); previousEdge.fill(-1);
  const signalClusterCount = new Uint8Array(graph.latE7.length);
  const signalClusterDistanceM = new Float64Array(graph.latE7.length);
  const heap = new Heap(); heap.push(0, start);
  const goalLat = graph.latE7[goal] / 1e7, goalLon = graph.lonE7[goal] / 1e7, speed = profile.cruiseSpeedKmh / 3.6;
  while (heap.length) {
    const node = heap.pop()!; if (node === goal) break;
    for (let edge = graph.edgeOffsets[node]; edge < graph.edgeOffsets[node + 1]; edge += 1) {
      if (!packedEdgeAllowed(graph, node, edge, profile, options)) continue;
      const incoming = previousEdge[node];
      if (!skipRestrictionFastPath && incoming >= 0 && restrictedTurn(graph, node, incoming, edge)) continue;
      const target = graph.edgeTo[edge], losses = packedEdgeLosses(graph, node, edge, profile, packedSignalStopProbability(graph, edge, profile));
      const cluster = advanceSignalCluster(graph, previous[node], node, edge, {
        count: signalClusterCount[node], distanceM: signalClusterDistanceM[node],
      }, incoming);
      losses.signals *= cluster.factor;
      let turnLoss = 0;
      if (previous[node] >= 0) {
        if (graph.highway[edge] === 17 && (incoming < 0 || graph.highway[incoming] !== 17)) turnLoss += profile.ferryBoardingLossSeconds;
        if (graph.highway[edge] === 20 && (incoming < 0 || graph.highway[incoming] !== 20)) turnLoss += profile.shinkansenTransferLossSeconds;
        const angle = packedEdgeTurnAngle(graph, incoming, edge);
        if ((graph.flags[node] & 1) && angle > 45) turnLoss += expectedRightTurnLoss(profile);
        turnLoss += uncontrolledTurn(graph, previous[node], node, edge, profile, incoming).seconds;
      }
      const value = costs[node] + losses.base + losses.signals + losses.stopSigns + losses.narrowUrban + losses.steepClimb + losses.switchbacks + turnLoss;
      if (value >= costs[target]) continue;
      costs[target] = value; previous[target] = node; previousEdge[target] = edge;
      signalClusterCount[target] = cluster.state.count;
      signalClusterDistanceM[target] = cluster.state.distanceM;
      heap.push(value + distance(graph.latE7[target] / 1e7, graph.lonE7[target] / 1e7, goalLat, goalLon) / speed, target);
    }
  }
  if (!Number.isFinite(costs[goal])) return { nodes: [], edges: [] };
  const nodes = [goal], edges: number[] = [];
  for (let node = goal; node !== start;) {
    const edge = previousEdge[node]; node = previous[node];
    if (node < 0 || edge < 0) return { nodes: [], edges: [] };
    nodes.push(node); edges.push(edge);
  }
  return { nodes: nodes.reverse(), edges: edges.reverse() };
}

export function packedAStar(graph: PackedRoutingGraph, start: number, goal: number, profile: RouteProfile, options: { avoidFerries?: boolean; avoidFerriesSouthOf?: number } = {}) {
  return packedAStarDetailed(graph, start, goal, profile, options).nodes;
}
