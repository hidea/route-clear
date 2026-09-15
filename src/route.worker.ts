/// <reference lib="webworker" />
import type { Coordinate, RouteCandidate, RouteProfile, RouteRequest, WorkerResponse } from './types';
import { aStar, edgeCost, nearestNode } from './routing/astar';
import { attachRoutingShapes, parseRoutingGraph, shapePoint, type PackedRoutingGraph } from './routing/binary';
import { advanceSignalCluster, expectedRightTurnLoss, nearestPackedNode, nearestPackedNodes, packedAStarDetailed, packedEdgeLosses, packedEdgeTurnAngle, packedHasConnection, packedSignalStopProbability, type SignalClusterState, uncontrolledTurn } from './routing/packedAstar';
import type { GraphEdge, RoutingGraph } from './routing/graph';
import { isOnKyushu } from './geography';
import { mergeRegionalCandidates, planRegionalSegments } from './routing/regional';
import { connectRouteEndpoints } from './routing/routeEndpoints';
import { nearestRoadSnaps, type RoadSnap } from './routing/roadAccess';

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;
type DataTile = { id: string; url: string; shapeUrl?: string; restrictionsUrl?: string; bbox: [number, number, number, number]; bytes?: number; shapeBytes?: number; detail?: boolean };
type DataManifest = { productionReady: boolean; ferryStatusUrl?: string; tiles: DataTile[] };
type AnyGraph = RoutingGraph | PackedRoutingGraph;
type RawRestriction = { fromWay: number; viaNode: number; toWay: number; only: boolean };
const graphCache = new Map<string, Promise<AnyGraph>>();
let manifestPromise: Promise<DataManifest> | undefined;
const toRad = (degree: number) => degree * Math.PI / 180;
const distance = (a: Coordinate, b: Coordinate) => {
  const earth = 6_371_000;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * earth * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
};

const JAPAN_SPINE: Coordinate[] = [
  { lat: 31.001, lon: 130.659 }, { lat: 31.596, lon: 130.557 }, { lat: 32.803, lon: 130.708 },
  { lat: 33.590, lon: 130.401 }, { lat: 33.956, lon: 130.941 }, { lat: 34.396, lon: 132.459 },
  { lat: 34.693, lon: 135.502 }, { lat: 35.011, lon: 135.768 }, { lat: 35.181, lon: 136.907 },
  { lat: 35.681, lon: 139.767 }, { lat: 36.391, lon: 139.060 }, { lat: 37.916, lon: 139.036 },
  { lat: 38.268, lon: 140.869 }, { lat: 40.824, lon: 140.740 }, { lat: 41.768, lon: 140.729 },
  { lat: 42.985, lon: 141.356 }, { lat: 43.770, lon: 142.365 }, { lat: 45.416, lon: 141.673 },
  { lat: 45.523, lon: 141.936 },
];

function interpolate(a: Coordinate, b: Coordinate, stepM = 3000): Array<[number, number, number]> {
  const count = Math.max(1, Math.ceil(distance(a, b) / stepM));
  return Array.from({ length: count }, (_, index) => {
    const ratio = index / count;
    const lat = a.lat + (b.lat - a.lat) * ratio;
    const lon = a.lon + (b.lon - a.lon) * ratio;
    const elevation = Math.max(0, 55 + 48 * Math.sin(lat * 2.7) + 24 * Math.sin(lon * 4.1));
    return [lon, lat, elevation];
  });
}

function buildGeometry(points: Coordinate[]) {
  const isTraverse = distance(points[0], points.at(-1)!) > 1_500_000;
  const controls = isTraverse ? [points[0], ...JAPAN_SPINE, points.at(-1)!] : points;
  const geometry: Array<[number, number, number]> = [];
  for (let index = 0; index < controls.length - 1; index += 1) geometry.push(...interpolate(controls[index], controls[index + 1]));
  const last = controls.at(-1)!;
  geometry.push([last.lon, last.lat, 5]);
  return geometry;
}

function candidate(id: string, name: string, points: Coordinate[], profile: RouteProfile, variant: number): RouteCandidate {
  const coordinates = buildGeometry(points).map(([lon, lat, ele], index) => [lon + Math.sin(index * 0.7) * variant * 0.008, lat, ele] as [number, number, number]);
  let distanceM = 0;
  let ascentM = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    distanceM += distance({ lat: coordinates[index - 1][1], lon: coordinates[index - 1][0] }, { lat: coordinates[index][1], lon: coordinates[index][0] });
    ascentM += Math.max(0, coordinates[index][2] - coordinates[index - 1][2]);
  }
  const signals = Math.round(distanceM / (variant ? 41_000 : 48_000));
  const rightTurns = Math.round(signals * 0.12);
  const uncontrolledRightTurns = Math.round(distanceM / 85_000);
  const uncontrolledLeftTurns = Math.round(distanceM / 100_000);
  const stops = Math.round(distanceM / 72_000);
  const narrowUrbanM = distanceM * (variant ? 0.055 : 0.038);
  const steepClimbM = distanceM * (variant ? 0.024 : 0.019);
  const switchbackM = distanceM * (variant ? 0.008 : 0.004);
  const signalLoss = profile.signalStopProbability * (profile.signalAverageWaitSeconds + profile.signalDecelAccelLossSeconds)
    + (1 - profile.signalStopProbability) * profile.signalPassSlowdownSeconds;
  const losses = {
    signals: signals * signalLoss,
    rightTurns: rightTurns * expectedRightTurnLoss(profile),
    uncontrolledTurns: uncontrolledRightTurns * profile.uncontrolledRightTurnLossSeconds + uncontrolledLeftTurns * profile.uncontrolledLeftTurnLossSeconds,
    stopSigns: stops * profile.stopSignLossSeconds,
    narrowUrban: narrowUrbanM / 1000 * profile.narrowUrbanLossSecondsPerKm,
    steepClimb: ascentM / 100 * profile.ascentLossSecondsPer100M,
    switchbacks: switchbackM / 1000 * profile.switchbackDescentLossSecondsPerKm,
  };
  const lossS = Object.values(losses).reduce((sum, value) => sum + value, 0);
  const movingS = distanceM / (profile.cruiseSpeedKmh / 3.6);
  return {
    id, name, coordinates,
    stats: {
      distanceM, cyclingDistanceM: distanceM, ferryDistanceM: 0, trainDistanceM: 0, durationS: movingS + lossS, lossS, ascentM, signals, signalRightTurns: rightTurns, uncontrolledRightTurns, uncontrolledLeftTurns,
      stopSigns: stops, steepClimbM, switchbackDescentM: switchbackM, narrowUrbanM, losses,
    },
  };
}

const contains = (bbox: DataTile['bbox'], point: Coordinate) =>
  point.lon >= bbox[0] && point.lat >= bbox[1] && point.lon <= bbox[2] && point.lat <= bbox[3];

const manifestUrl = () => new URL('../data/manifest.json', ctx.location.href);

function getManifest() {
  if (!manifestPromise) manifestPromise = fetch(manifestUrl()).then((response) => {
    if (!response.ok) throw new Error(`データマニフェスト: HTTP ${response.status}`);
    return response.json() as Promise<DataManifest>;
  });
  return manifestPromise;
}

async function loadTileGraph(tile: DataTile, manifest: DataManifest, report?: (message: string, progress: number) => void, progress = 0.22): Promise<AnyGraph> {
  const baseUrl = manifestUrl();
  report?.(`道路・形状データ ${Math.round(((tile.bytes ?? 0) + (tile.shapeBytes ?? 0)) / 1024 / 1024)} MBを取得中`, progress);
  const url = new URL(tile.url, baseUrl).href;
  if (!graphCache.has(url)) {
    const shapeResponsePromise = tile.shapeUrl ? fetch(new URL(tile.shapeUrl, baseUrl)) : undefined;
    const statusResponsePromise = manifest.ferryStatusUrl ? fetch(new URL(manifest.ferryStatusUrl, baseUrl)) : undefined;
    const restrictionResponsePromise = tile.restrictionsUrl ? fetch(new URL(tile.restrictionsUrl, baseUrl)) : undefined;
    graphCache.set(url, fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`道路グラフ: HTTP ${response.status}`);
      if (!/\.rcg(?:\.br)?$/.test(new URL(url).pathname)) return response.json() as Promise<RoutingGraph>;
      const graph = parseRoutingGraph(await response.arrayBuffer());
      if (shapeResponsePromise) {
        const shapeResponse = await shapeResponsePromise;
        if (!shapeResponse.ok) throw new Error(`道路形状: HTTP ${shapeResponse.status}`);
        attachRoutingShapes(graph, await shapeResponse.arrayBuffer());
      }
      if (statusResponsePromise) {
        const statusResponse = await statusResponsePromise;
        if (!statusResponse.ok) throw new Error(`フェリー運航状態: HTTP ${statusResponse.status}`);
        const status = await statusResponse.json() as { blockedWayIds: Array<{ wayId: number }> };
        graph.blockedFerryWays = new Set(status.blockedWayIds.map((entry) => entry.wayId));
      }
      if (restrictionResponsePromise) {
        const restrictionResponse = await restrictionResponsePromise;
        if (!restrictionResponse.ok) throw new Error(`右左折制限: HTTP ${restrictionResponse.status}`);
        const restrictions = await restrictionResponse.json() as RawRestriction[];
        graph.turnRules = new Map();
        graph.turnRuleNodes = new Set();
        for (const restriction of restrictions) {
          const key = `${restriction.viaNode}:${restriction.fromWay}`;
          const rule = graph.turnRules.get(key) ?? { only: new Set<number>(), no: new Set<number>() };
          (restriction.only ? rule.only : rule.no).add(restriction.toWay);
          graph.turnRules.set(key, rule);
          graph.turnRuleNodes.add(restriction.viaNode);
        }
      }
      return graph;
    }));
  }
  return graphCache.get(url)!;
}

function evictTileGraph(tile: DataTile) {
  graphCache.delete(new URL(tile.url, manifestUrl()).href);
}

async function findGraph(points: Coordinate[], report?: (message: string, progress: number) => void, overviewOnly = false): Promise<{ graph: AnyGraph; tile: DataTile; manifest: DataManifest } | undefined> {
  const manifest = await getManifest();
  const tile = overviewOnly
    ? manifest.tiles.find((candidate) => candidate.id === 'overview')
    : manifest.tiles.find((candidate) => points.every((point) => contains(candidate.bbox, point)));
  if (!tile) return undefined;
  return { graph: await loadTileGraph(tile, manifest, report), tile, manifest };
}

function graphCandidate(graph: RoutingGraph, points: Coordinate[], profile: RouteProfile, id = 'real-road', name = '標準ルート'): RouteCandidate {
  const snapped = points.map((point) => nearestNode(graph, point));
  const path: number[] = [];
  for (let index = 1; index < snapped.length; index += 1) {
    const segment = aStar(graph, snapped[index - 1], snapped[index], profile);
    if (segment.length === 0) throw new Error(`経由区間${index}の実道路経路がありません`);
    path.push(...(path.length ? segment.slice(1) : segment));
  }
  const edgeMap = new Map<string, GraphEdge>();
  graph.edges.forEach((edge) => edgeMap.set(`${edge.from}:${edge.to}`, edge));
  let distanceM = 0; let cyclingDistanceM = 0; let ferryDistanceM = 0; let trainDistanceM = 0; let durationS = 0; let signals = 0; let stopSigns = 0; let narrowUrbanM = 0;
  const losses = { signals: 0, rightTurns: 0, uncontrolledTurns: 0, stopSigns: 0, narrowUrban: 0, steepClimb: 0, switchbacks: 0, ferries: 0, shinkansen: 0 };
  for (let index = 1; index < path.length; index += 1) {
    const edge = edgeMap.get(`${path[index - 1]}:${path[index]}`);
    if (!edge) continue;
    const target = graph.nodes[path[index]];
    const base = edge.distanceM / (profile.cruiseSpeedKmh / 3.6);
    const total = edgeCost(edge, target, profile);
    distanceM += edge.distanceM; durationS += total;
    if (edge.highway === 'ferry') ferryDistanceM += edge.distanceM;
    else if (edge.highway === 'train') trainDistanceM += edge.distanceM;
    else cyclingDistanceM += edge.distanceM;
    if (target.signal) { signals += 1; losses.signals += total - base; }
    if (target.stop) { stopSigns += 1; losses.stopSigns += profile.stopSignLossSeconds; }
    if (edge.widthM !== undefined && edge.widthM < 3.5) narrowUrbanM += edge.distanceM;
  }
  const lossS = Object.values(losses).reduce((sum, value) => sum + value, 0);
  return {
    id, name,
    coordinates: path.map((index) => [graph.nodes[index].lon, graph.nodes[index].lat, 0]),
    stats: { distanceM, cyclingDistanceM, ferryDistanceM, trainDistanceM, durationS, lossS, ascentM: 0, signals, signalRightTurns: 0, uncontrolledRightTurns: 0, uncontrolledLeftTurns: 0, stopSigns, steepClimbM: 0, switchbackDescentM: 0, narrowUrbanM, losses },
  };
}

function packedCandidate(graph: PackedRoutingGraph, points: Coordinate[], profile: RouteProfile, id = 'real-road', name = '標準ルート', evaluationProfile = profile, options: { avoidFerries?: boolean; avoidFerriesSouthOf?: number } = {}, includeLocalSnaps = false): RouteCandidate {
  if (points.length > 2) {
    const parts = points.slice(1).map((point, index) => packedCandidate(
      graph,
      [points[index], point],
      profile,
      `${id}-leg-${index + 1}`,
      name,
      evaluationProfile,
      options,
      includeLocalSnaps,
    ));
    return mergeRegionalCandidates(parts, id, name);
  }

  const path: number[] = [];
  const pathEdges: number[] = [];
  let selectedStartSnap: RoadSnap | undefined;
  let selectedGoalSnap: RoadSnap | undefined;
  const competitiveSnaps = (snaps: RoadSnap[]) => {
    const nearest = snaps[0]?.snapDistanceM ?? Infinity;
    // Retain both directed copies of the same physical road, while preventing
    // a more distant parallel street from winning merely because its route is shorter.
    return snaps.filter((snap) => snap.snapDistanceM <= nearest + 3);
  };
  for (let index = 1; index < points.length; index += 1) {
    const startSnaps = path.length
      ? [{ node: path.at(-1)!, access: [] as RouteCandidate['coordinates'], distanceSquared: 0, snapDistanceM: 0, accessDistanceM: 0 }]
      : competitiveSnaps(nearestRoadSnaps(graph, points[index - 1], 'start'));
    const goalSnaps = index === points.length - 1
      ? competitiveSnaps(nearestRoadSnaps(graph, points[index], 'goal'))
      : nearestPackedNodes(graph, points[index], 8, includeLocalSnaps).map((node) => ({ node, access: [] as RouteCandidate['coordinates'], distanceSquared: 0, snapDistanceM: 0, accessDistanceM: 0 }));
    if (!startSnaps.length || !goalSnaps.length || !packedHasConnection(graph, startSnaps.map(({ node }) => node), goalSnaps.map(({ node }) => node), profile, options)) throw new Error(`経由区間${index}の実道路経路がありません`);
    const pairs = startSnaps.flatMap((start, startRank) => goalSnaps.map((goal, goalRank) => ({ start, goal, rank: startRank + goalRank }))).sort((a, b) => a.rank - b.rank);
    let segment = { nodes: [] as number[], edges: [] as number[] };
    let usedPair: typeof pairs[number] | undefined;
    let bestScore = Infinity;
    for (const pair of pairs) {
      const candidate = packedAStarDetailed(graph, pair.start.node, pair.goal.node, profile, options);
      if (!candidate.nodes.length) continue;
      const pathDistanceM = candidate.edges.reduce((sum, edge) => sum + graph.distanceDm[edge] / 10, 0);
      const score = pair.start.accessDistanceM + pathDistanceM + pair.goal.accessDistanceM;
      if (score < bestScore) { segment = candidate; usedPair = pair; bestScore = score; }
    }
    if (!segment.nodes.length || !usedPair) throw new Error(`経由区間${index}の実道路経路がありません`);
    if (!path.length) selectedStartSnap = usedPair.start;
    if (index === points.length - 1) selectedGoalSnap = usedPair.goal;
    path.push(...(path.length ? segment.nodes.slice(1) : segment.nodes));
    pathEdges.push(...segment.edges);
  }
  let distanceM = 0, cyclingDistanceM = 0, ferryDistanceM = 0, trainDistanceM = 0, durationS = 0, ascentM = 0, signals = 0, signalRightTurns = 0, uncontrolledRightTurns = 0, uncontrolledLeftTurns = 0, stopSigns = 0, steepClimbM = 0, switchbackDescentM = 0, narrowUrbanM = 0;
  const losses = { signals: 0, rightTurns: 0, uncontrolledTurns: 0, stopSigns: 0, narrowUrban: 0, steepClimb: 0, switchbacks: 0, ferries: 0, shinkansen: 0 };
  let signalCluster: SignalClusterState = { count: 0, distanceM: 0 };
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1], to = path[index];
    const edge = pathEdges[index - 1];
    const edgeLosses = packedEdgeLosses(graph, from, edge, evaluationProfile, packedSignalStopProbability(graph, edge, evaluationProfile));
    const previousEdge = index >= 2 ? pathEdges[index - 2] : -1;
    const cluster = advanceSignalCluster(graph, index >= 2 ? path[index - 2] : -1, from, edge, signalCluster, previousEdge);
    edgeLosses.signals *= cluster.factor;
    signalCluster = cluster.state;
    const edgeDistance = graph.distanceDm[edge] / 10;
    distanceM += edgeDistance;
    if (graph.highway[edge] === 17) ferryDistanceM += edgeDistance;
    else if (graph.highway[edge] === 20) trainDistanceM += edgeDistance;
    else cyclingDistanceM += edgeDistance;
    durationS += edgeLosses.base + edgeLosses.signals + edgeLosses.stopSigns + edgeLosses.narrowUrban + edgeLosses.steepClimb + edgeLosses.switchbacks;
    losses.signals += edgeLosses.signals; losses.stopSigns += edgeLosses.stopSigns; losses.narrowUrban += edgeLosses.narrowUrban; losses.steepClimb += edgeLosses.steepClimb; losses.switchbacks += edgeLosses.switchbacks;
    signals += Number(Boolean(graph.flags[to] & 1) && cluster.factor === 1); stopSigns += Number(Boolean(graph.flags[to] & 2));
    if (edgeLosses.narrowUrban > 0) narrowUrbanM += edgeDistance;
    if (edgeLosses.ascentM > 0) steepClimbM += edgeDistance;
    if (edgeLosses.switchbacks > 0) switchbackDescentM += edgeDistance;
    ascentM += edgeLosses.ascentM;
    if (index >= 2) {
      if (graph.highway[edge] === 17 && (previousEdge < 0 || graph.highway[previousEdge] !== 17)) { losses.ferries += evaluationProfile.ferryBoardingLossSeconds; durationS += evaluationProfile.ferryBoardingLossSeconds; }
      if (graph.highway[edge] === 20 && (previousEdge < 0 || graph.highway[previousEdge] !== 20)) { losses.shinkansen += evaluationProfile.shinkansenTransferLossSeconds; durationS += evaluationProfile.shinkansenTransferLossSeconds; }
      const angle = packedEdgeTurnAngle(graph, previousEdge, edge);
      if ((graph.flags[from] & 1) && angle > 45) { const value = expectedRightTurnLoss(evaluationProfile); signalRightTurns += 1; losses.rightTurns += value; durationS += value; }
      const uncontrolled = uncontrolledTurn(graph, path[index - 2], from, edge, evaluationProfile, previousEdge);
      if (uncontrolled.direction === 'right') uncontrolledRightTurns += 1;
      if (uncontrolled.direction === 'left') uncontrolledLeftTurns += 1;
      losses.uncontrolledTurns += uncontrolled.seconds; durationS += uncontrolled.seconds;
    }
  }
  const lossS = Object.values(losses).reduce((sum, value) => sum + value, 0);
  const coordinates: Array<[number, number, number]> = [];
  if (path.length) coordinates.push([graph.lonE7[path[0]] / 1e7, graph.latE7[path[0]] / 1e7, graph.elevationsDm[path[0]] === -32768 ? 0 : graph.elevationsDm[path[0]] / 10]);
  for (let index = 1; index < path.length; index += 1) {
    const to = path[index], edge = pathEdges[index - 1];
    if (graph.shapeOffsets && graph.shapeView) {
      for (let point = graph.shapeOffsets[edge]; point < graph.shapeOffsets[edge + 1]; point += 1) coordinates.push(shapePoint(graph, point));
    }
    coordinates.push([graph.lonE7[to] / 1e7, graph.latE7[to] / 1e7, graph.elevationsDm[to] === -32768 ? 0 : graph.elevationsDm[to] / 10]);
  }
  const connectedCoordinates = path.length && selectedStartSnap && selectedGoalSnap
    ? [
      ...selectedStartSnap.access,
      ...coordinates.slice(selectedStartSnap.access.length && Math.abs(selectedStartSnap.access.at(-1)![0] - coordinates[0][0]) <= 1e-7 && Math.abs(selectedStartSnap.access.at(-1)![1] - coordinates[0][1]) <= 1e-7 ? 1 : 0),
      ...selectedGoalSnap.access.slice(selectedGoalSnap.access.length && Math.abs(selectedGoalSnap.access[0][0] - coordinates.at(-1)![0]) <= 1e-7 && Math.abs(selectedGoalSnap.access[0][1] - coordinates.at(-1)![1]) <= 1e-7 ? 1 : 0),
    ]
    : coordinates;
  return { id, name, coordinates: connectedCoordinates, stats: { distanceM, cyclingDistanceM, ferryDistanceM, trainDistanceM, durationS, lossS, ascentM, signals, signalRightTurns, uncontrolledRightTurns, uncontrolledLeftTurns, stopSigns, steepClimbM, switchbackDescentM, narrowUrbanM, losses } };
}

async function refineWithRegionalGraphs(
  guide: RouteCandidate,
  overviewGraph: PackedRoutingGraph,
  manifest: DataManifest,
  requiredPoints: Coordinate[],
  routeProfile: RouteProfile,
  evaluationProfile: RouteProfile,
  report: (message: string, progress: number) => void,
  options: { avoidFerries?: boolean; avoidFerriesSouthOf?: number } = {},
): Promise<RouteCandidate> {
  const segments = planRegionalSegments(guide.coordinates, manifest.tiles.filter((tile) => tile.detail));
  if (!segments.length) return guide;
  const parts: RouteCandidate[] = [];
  const requiredIndexes = requiredPoints.map((point, pointIndex) => {
    if (pointIndex === 0) return { point, index: 0 };
    if (pointIndex === requiredPoints.length - 1) return { point, index: guide.coordinates.length - 1 };
    let bestIndex = 0;
    let bestDistance = Infinity;
    for (let index = 0; index < guide.coordinates.length; index += 1) {
      const [lon, lat] = guide.coordinates[index];
      const value = distance(point, { lat, lon });
      if (value < bestDistance) { bestDistance = value; bestIndex = index; }
    }
    return { point, index: bestIndex };
  });

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const progress = 0.48 + (index / segments.length) * 0.42;
    report(`地方詳細 ${segment.tile.id} (${index + 1}/${segments.length})`, progress);
    const startRequired = requiredIndexes.find((required) => required.index === segment.startIndex)?.point;
    const endRequired = requiredIndexes.find((required) => required.index === segment.endIndex)?.point;
    const segmentPoints = [
      startRequired ?? segment.start,
      ...requiredIndexes.filter((required) => required.index > segment.startIndex && required.index < segment.endIndex).map((required) => required.point),
      endRequired ?? segment.end,
    ];
    try {
      const graph = await loadTileGraph(segment.tile, manifest, report, progress);
      if (!('latE7' in graph)) throw new Error(`${segment.tile.id}の詳細グラフ形式が不正です`);
      const startNode = nearestPackedNode(graph, segment.start);
      const endNode = nearestPackedNode(graph, segment.end);
      const snappedStart = { lat: graph.latE7[startNode] / 1e7, lon: graph.lonE7[startNode] / 1e7 };
      const snappedEnd = { lat: graph.latE7[endNode] / 1e7, lon: graph.lonE7[endNode] / 1e7 };
      const startSnapM = distance(segment.start, snappedStart);
      const endSnapM = distance(segment.end, snappedEnd);
      if (startSnapM > 5_000 || endSnapM > 5_000) {
        throw new Error(`${segment.tile.id}の境界地点 ${segment.start.lat.toFixed(3)},${segment.start.lon.toFixed(3)} / ${segment.end.lat.toFixed(3)},${segment.end.lon.toFixed(3)} が詳細道路から離れすぎています（${Math.round(startSnapM / 1000)} km / ${Math.round(endSnapM / 1000)} km）`);
      }
      parts.push(packedCandidate(graph, segmentPoints, routeProfile, `${guide.id}-${segment.tile.id}`, guide.name, evaluationProfile, options, true));
    } catch (error) {
      report(`${segment.tile.id}は全国概要で接続: ${error instanceof Error ? error.message : '地方境界を接続できません'}`, progress);
      const fallback = packedCandidate(overviewGraph, segmentPoints, routeProfile, `${guide.id}-${segment.tile.id}-overview`, guide.name, evaluationProfile, options);
      fallback.coordinates = guide.coordinates.slice(segment.startIndex, segment.endIndex + 1);
      parts.push(fallback);
    } finally {
      evictTileGraph(segment.tile);
    }
  }
  report('地方詳細ルートを結合中', 0.92);
  return mergeRegionalCandidates(parts, guide.id, guide.name);
}

const balancedProfile = (profile: RouteProfile): RouteProfile => ({
  ...profile,
  signalAverageWaitSeconds: profile.signalAverageWaitSeconds * 0.4,
  signalDecelAccelLossSeconds: profile.signalDecelAccelLossSeconds * 0.4,
  signalPassSlowdownSeconds: profile.signalPassSlowdownSeconds * 0.4,
  rightTurnTwoStageLossSeconds: profile.rightTurnTwoStageLossSeconds * 0.4,
  rightTurnCrosswalkSuccessLossSeconds: profile.rightTurnCrosswalkSuccessLossSeconds * 0.4,
  rightTurnCrosswalkMissLossSeconds: profile.rightTurnCrosswalkMissLossSeconds * 0.4,
  uncontrolledRightTurnLossSeconds: profile.uncontrolledRightTurnLossSeconds * 0.4,
  majorRoadCrossingLossSeconds: profile.majorRoadCrossingLossSeconds * 0.4,
  majorRoadRightTurnAdditionalLossSeconds: profile.majorRoadRightTurnAdditionalLossSeconds * 0.4,
  signalYRightBranchLossSeconds: profile.signalYRightBranchLossSeconds * 0.4,
  signalLeftTurnLossSeconds: profile.signalLeftTurnLossSeconds * 0.4,
  uncontrolledLeftTurnLossSeconds: profile.uncontrolledLeftTurnLossSeconds * 0.4,
  tJunctionTurnLossSeconds: profile.tJunctionTurnLossSeconds * 0.4,
  stopSignLossSeconds: profile.stopSignLossSeconds * 0.4,
  narrowUrbanLossSecondsPerKm: profile.narrowUrbanLossSecondsPerKm * 0.4,
  ascentLossSecondsPer100M: profile.ascentLossSecondsPer100M * 0.4,
  switchbackDescentLossSecondsPerKm: profile.switchbackDescentLossSecondsPerKm * 0.4,
  ferryBoardingLossSeconds: profile.ferryBoardingLossSeconds * 0.4,
  shinkansenTransferLossSeconds: profile.shinkansenTransferLossSeconds * 0.4,
});

ctx.onmessage = async (event: MessageEvent<RouteRequest>) => {
  const request = event.data;
  if (request.type !== 'route') return;
  try {
    const progress = (message: string, value: number) => ctx.postMessage({ type: 'progress', id: request.id, message, progress: value } satisfies WorkerResponse);
    progress('全国概要グラフを確認中', 0.15);
    let graphSelection = await findGraph(request.points, progress);
    if (graphSelection && 'latE7' in graphSelection.graph) {
      const snapTooFar = request.points.some((point) => {
        const graph = graphSelection!.graph as PackedRoutingGraph;
        // Detail tiles contain the local streets that user-selected points are
        // most likely to sit on.  Restricting this check to major roads can
        // incorrectly reject an otherwise well-covered point.
        const node = nearestPackedNode(graph, point, Boolean(graphSelection!.tile.detail));
        return distance(point, { lat: graph.latE7[node] / 1e7, lon: graph.lonE7[node] / 1e7 }) > 5_000;
      });
      if (snapTooFar) {
        progress('地方データの実収録範囲外を検出。全国概要グラフへ切替中', 0.34);
        graphSelection = await findGraph(request.points, progress, true);
      }
    }
    if (graphSelection) {
      const { graph, tile, manifest } = graphSelection;
      progress('実道路グラフへ地点をスナップ中', 0.45);
      const packed = 'latE7' in graph;
      // Overview data intentionally snaps to its sparse trunk network. Detail
      // data can and should snap control points to all routable local streets.
      const includeLocalSnaps = packed && Boolean(tile.detail);
      const refine = async (guide: RouteCandidate, routeProfile: RouteProfile, requiredPoints = request.points, evaluationProfile = request.profile, options: { avoidFerries?: boolean; avoidFerriesSouthOf?: number } = {}) =>
        packed && tile.id === 'overview'
          ? refineWithRegionalGraphs(guide, graph as PackedRoutingGraph, manifest, requiredPoints, routeProfile, evaluationProfile, progress, options)
          : guide;
      const crossesFromKyushu = isOnKyushu(request.points[0]) && request.points.at(-1)!.lat > 34.5;
      let routes: RouteCandidate[];
      if (packed && crossesFromKyushu) {
        const candidates: RouteCandidate[] = [];
        progress('関門海峡経由を探索中', 0.58);
        try {
          const options = { avoidFerriesSouthOf: 34.5 };
          const guide = packedCandidate(graph as PackedRoutingGraph, request.points, request.profile, 'kanmon', '関門海峡経由', request.profile, options, includeLocalSnaps);
          candidates.push(await refine(guide, request.profile, request.points, request.profile, options));
        } catch {
          // A missing optional candidate must not discard another independently valid route.
        }
        if (request.profile.maxFerryLegKm > 0) {
          progress('臼杵・八幡浜フェリー経由を探索中', 0.76);
          const ferryPoints = [request.points[0], { lat: 33.126, lon: 131.818 }, { lat: 33.457, lon: 132.437 }, ...request.points.slice(1)];
          try {
            const guide = packedCandidate(graph as PackedRoutingGraph, ferryPoints, request.profile, 'usuki-yawatahama', '臼杵→八幡浜フェリー経由', request.profile, {}, includeLocalSnaps);
            candidates.push(await refine(guide, request.profile, ferryPoints));
          } catch {
            // Keep the independently valid Kanmon candidate when this alternative is unavailable.
          }
        } else {
          progress('フェリー上限が0 kmのためフェリー候補を省略', 0.76);
        }
        if (candidates.length === 0) throw new Error('九州から本州方面への実道路経路がありません');
        routes = candidates.sort((a, b) => a.stats.durationS - b.stats.durationS);
      } else {
        const guide = packed ? packedCandidate(graph as PackedRoutingGraph, request.points, request.profile, 'real-road', '標準ルート', request.profile, {}, includeLocalSnaps) : graphCandidate(graph as RoutingGraph, request.points, request.profile);
        routes = [await refine(guide, request.profile)];
      }
      if (request.alternatives > 0 && !crossesFromKyushu) {
        progress('距離寄りの比較候補を探索中', 0.78);
        const profile = balancedProfile(request.profile);
        const guide = packed ? packedCandidate(graph as PackedRoutingGraph, request.points, profile, 'balanced', '距離優先ルート', request.profile, {}, includeLocalSnaps) : graphCandidate(graph as RoutingGraph, request.points, profile, 'balanced', '距離優先ルート');
        routes.push(await refine(guide, profile));
      }
      const connectedRoutes = routes.map((route) => connectRouteEndpoints(route, request.points));
      ctx.postMessage({ type: 'result', id: request.id, routes: connectedRoutes } satisfies WorkerResponse);
      return;
    }
    throw new Error('日本国内の道路データ範囲に地点を指定してください');
  } catch (error) {
    ctx.postMessage({ type: 'error', id: request.id, message: error instanceof Error ? error.message : '探索に失敗しました' } satisfies WorkerResponse);
  }
};
