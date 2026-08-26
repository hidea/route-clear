import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const resourceDir = path.join(root, 'resources');
const graphDir = path.join(root, 'public/data/regions');
const graphNames = ['kanto-region', 'chubu-region', 'tohoku-region'];
const radiusM = 6_371_000;
const radians = (value) => value * Math.PI / 180;

function readGraph(name) {
  const raw = path.join(graphDir, `${name}.rcg`);
  if (fs.existsSync(raw)) return fs.readFileSync(raw);
  return zlib.brotliDecompressSync(fs.readFileSync(`${raw}.br`));
}

function distance(a, b) {
  const dLat = radians(b.lat - a.lat), dLon = radians(b.lon - a.lon);
  const value = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * radiusM * Math.asin(Math.sqrt(value));
}

function bearing(a, b) {
  const dLon = radians(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(radians(b.lat));
  const x = Math.cos(radians(a.lat)) * Math.sin(radians(b.lat))
    - Math.sin(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.cos(dLon);
  return Math.atan2(y, x) * 180 / Math.PI;
}

const angle = (from, to) => ((to - from + 540) % 360) - 180;
const roadPriority = (highway) => {
  if (highway <= 2) return 0;
  if (highway <= 4) return 1;
  if (highway <= 6) return 2;
  if (highway <= 8) return 3;
  if (highway === 9 || highway === 16) return 4;
  if (highway >= 10 && highway <= 13) return 5;
  return 6;
};

function parseRide(file) {
  const xml = fs.readFileSync(file, 'utf8');
  const pointPattern = /<trkpt lat="([^"]+)" lon="([^"]+)">([\s\S]*?)<\/trkpt>/g;
  const points = [];
  let match;
  while ((match = pointPattern.exec(xml))) {
    const time = match[3].match(/<time>([^<]+)/);
    if (!time) continue;
    points.push({ lat: Number(match[1]), lon: Number(match[2]), time: Date.parse(time[1]), distanceM: 0, speedKmh: 0 });
  }
  for (let index = 1; index < points.length; index += 1) {
    const distanceM = distance(points[index - 1], points[index]);
    const elapsedS = (points[index].time - points[index - 1].time) / 1000;
    points[index].distanceM = points[index - 1].distanceM + distanceM;
    points[index].speedKmh = elapsedS > 0 && elapsedS <= 10 ? distanceM / elapsedS * 3.6 : 0;
  }
  const grid = new Map();
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    const key = `${Math.floor(point.lat * 2_000)}:${Math.floor(point.lon * 2_000)}`;
    const bucket = grid.get(key) ?? [];
    bucket.push(index);
    grid.set(key, bucket);
  }
  return { file: path.basename(file), points, grid };
}

const rides = fs.readdirSync(resourceDir)
  .filter((file) => file.endsWith('.gpx'))
  .sort()
  .map((file) => parseRide(path.join(resourceDir, file)));

function nearestRideHits(lat, lon) {
  const result = [];
  const gridLat = Math.floor(lat * 2_000), gridLon = Math.floor(lon * 2_000);
  for (let rideIndex = 0; rideIndex < rides.length; rideIndex += 1) {
    const ride = rides[rideIndex];
    let nearest = -1, nearestDistance = Infinity;
    for (let latCell = gridLat - 1; latCell <= gridLat + 1; latCell += 1) {
      for (let lonCell = gridLon - 1; lonCell <= gridLon + 1; lonCell += 1) {
        for (const pointIndex of ride.grid.get(`${latCell}:${lonCell}`) ?? []) {
          const value = distance({ lat, lon }, ride.points[pointIndex]);
          if (value < nearestDistance) { nearest = pointIndex; nearestDistance = value; }
        }
      }
    }
    if (nearest >= 0 && nearestDistance <= 12) result.push({ rideIndex, pointIndex: nearest, offsetM: nearestDistance });
  }
  return result;
}

function pointAtDistance(points, origin, targetM) {
  let index = origin;
  if (targetM < points[origin].distanceM) while (index > 0 && points[index].distanceM > targetM) index -= 1;
  else while (index + 1 < points.length && points[index].distanceM < targetM) index += 1;
  return index;
}

function uniqueArms(arms) {
  const unique = [];
  for (const arm of arms.toSorted((a, b) => a.bearing - b.bearing)) {
    if (unique.some((item) => item.way === arm.way && Math.abs(angle(item.bearing, arm.bearing)) < 15)) continue;
    unique.push(arm);
  }
  return unique;
}

function directionCount(arms) {
  const directions = [];
  for (const arm of arms) if (!directions.some((value) => Math.abs(angle(value, arm.bearing)) < 25)) directions.push(arm.bearing);
  return directions.length;
}

function eventFromHit(node, hit) {
  const ride = rides[hit.rideIndex], points = ride.points, center = hit.pointIndex;
  const before = pointAtDistance(points, center, points[center].distanceM - 35);
  const after = pointAtDistance(points, center, points[center].distanceM + 35);
  const low = pointAtDistance(points, center, points[center].distanceM - 100);
  const high = pointAtDistance(points, center, points[center].distanceM + 100);
  if (low === 0 || high >= points.length - 1 || before === center || after === center) return undefined;

  const towardBefore = bearing(node, points[before]), towardAfter = bearing(node, points[after]);
  const arms = uniqueArms(node.arms);
  const incoming = arms.toSorted((a, b) => Math.abs(angle(towardBefore, a.bearing)) - Math.abs(angle(towardBefore, b.bearing)))[0];
  const outgoing = arms.toSorted((a, b) => Math.abs(angle(towardAfter, a.bearing)) - Math.abs(angle(towardAfter, b.bearing)))[0];
  if (!incoming || !outgoing) return undefined;
  if (Math.abs(angle(towardBefore, incoming.bearing)) > 35 || Math.abs(angle(towardAfter, outgoing.bearing)) > 35) return undefined;
  if (incoming.way === outgoing.way && Math.abs(angle(incoming.bearing, outgoing.bearing)) < 45) return undefined;

  let stopped = false, stationaryS = 0, stationaryRunS = 0;
  for (let index = low + 1; index <= high; index += 1) {
    const elapsedS = (points[index].time - points[index - 1].time) / 1000;
    if (elapsedS <= 0 || elapsedS > 10) { stationaryRunS = 0; continue; }
    if (points[index].speedKmh < 0.7) {
      stationaryRunS += elapsedS;
      stationaryS = Math.max(stationaryS, stationaryRunS);
    } else stationaryRunS = 0;
    if (points[index].distanceM <= points[center].distanceM + 15 && points[index].speedKmh < 1) stopped = true;
  }
  if (stationaryS > 300) return undefined;

  const traverseS = (points[high].time - points[low].time) / 1000;
  if (traverseS <= 0 || traverseS > 500) return undefined;
  const localSpeeds = [];
  const referenceLow = pointAtDistance(points, center, points[center].distanceM - 500);
  const referenceHigh = pointAtDistance(points, center, points[center].distanceM + 500);
  for (let index = referenceLow; index <= referenceHigh; index += 1) {
    if (points[index].speedKmh >= 8 && points[index].speedKmh <= 45) localSpeeds.push(points[index].speedKmh);
  }
  localSpeeds.sort((a, b) => a - b);
  const referenceKmh = localSpeeds[Math.floor(localSpeeds.length * 0.7)] ?? 27;
  const expectedS = (points[high].distanceM - points[low].distanceM) / (referenceKmh / 3.6);
  const turnAngle = angle(bearing(points[before], points[center]), bearing(points[center], points[after]));
  const direction = turnAngle > 45 ? 'right' : turnAngle < -45 ? 'left' : 'straight';
  const incomingPriority = roadPriority(incoming.highway), outgoingPriority = roadPriority(outgoing.highway);
  const armCount = directionCount(arms);
  const straightAheadBearing = (incoming.bearing + 180) % 360;
  const hasStraightAheadArm = arms.some((arm) => arm !== incoming
    && Math.abs(angle(straightAheadBearing, arm.bearing)) <= 35);
  const junction = armCount === 3 && !hasStraightAheadArm ? 'T-head' : 'ordinary';
  // A true T-head has no straight exit. A straight GPS classification here means
  // the node/trajectory match is geometrically inconsistent, so exclude it.
  if (junction === 'T-head' && direction === 'straight') return undefined;
  const competing = arms.filter((arm) => arm.way !== incoming.way && arm.way !== outgoing.way);
  const competingPriority = competing.length ? Math.min(...competing.map((arm) => roadPriority(arm.highway))) : undefined;
  const roadContext = outgoingPriority < incomingPriority
    ? 'merge-to-major'
    : direction !== 'straight' && competingPriority !== undefined && incomingPriority < competingPriority
      ? 'turn-from-major'
      : 'ordinary';
  return {
    file: ride.file,
    time: new Date(points[center].time).toISOString(),
    lat: node.lat,
    lon: node.lon,
    pointIndex: center,
    routeDistanceM: points[center].distanceM,
    offsetM: hit.offsetM,
    stopSign: Boolean(node.flags & 2),
    signal: Boolean(node.flags & 1),
    stopped,
    stationaryS,
    lossS: Math.max(0, traverseS - expectedS),
    direction,
    turnAngle,
    junction,
    armCount,
    roadContext,
    incomingPriority,
    outgoingPriority,
    competingPriority,
    incomingUrban: incoming.urban,
    outgoingUrban: outgoing.urban,
  };
}

const rawEvents = [], matchedStops = [];
for (const graphName of graphNames) {
  const bytes = readGraph(graphName);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nodeCount = view.getUint32(4, true), edgeCount = view.getUint32(8, true);
  const candidates = new Map();
  let offset = 12;
  for (let node = 0; node < nodeCount; node += 1, offset += 20) {
    const flags = view.getUint8(offset + 18);
    const lat = view.getInt32(offset + 8, true) / 1e7, lon = view.getInt32(offset + 12, true) / 1e7;
    const hits = nearestRideHits(lat, lon);
    if (hits.length) candidates.set(node, { lat, lon, flags, hits, arms: [] });
  }
  for (let edge = 0; edge < edgeCount; edge += 1, offset += 28) {
    const from = view.getUint32(offset, true), to = view.getUint32(offset + 4, true);
    const highway = view.getUint8(offset + 20), way = Number(view.getBigInt64(offset + 12, true));
    const fromCandidate = candidates.get(from);
    const urban = Boolean(view.getUint8(offset + 24) >> 7);
    if (fromCandidate) fromCandidate.arms.push({ way, highway, urban, bearing: view.getUint8(offset + 25) / 256 * 360 });
    const toCandidate = candidates.get(to);
    if (toCandidate) toCandidate.arms.push({ way, highway, urban, bearing: (view.getUint8(offset + 26) / 256 * 360 + 180) % 360 });
  }
  for (const candidate of candidates.values()) {
    if (candidate.flags & 2) {
      for (const hit of candidate.hits) {
        const point = rides[hit.rideIndex].points[hit.pointIndex];
        matchedStops.push({
          file: rides[hit.rideIndex].file,
          time: point.time,
          routeDistanceM: point.distanceM,
        });
      }
    }
    if (directionCount(uniqueArms(candidate.arms)) < 3) continue;
    for (const hit of candidate.hits) {
      const event = eventFromHit(candidate, hit);
      if (event) rawEvents.push(event);
    }
  }
}

for (const event of rawEvents) {
  const eventTime = Date.parse(event.time);
  event.stopSign ||= matchedStops.some((stop) => stop.file === event.file
    && stop.routeDistanceM >= event.routeDistanceM - 60
    && stop.routeDistanceM <= event.routeDistanceM + 15
    && Math.abs(stop.time - eventTime) <= 30_000);
}

rawEvents.sort((a, b) => a.file.localeCompare(b.file) || a.time.localeCompare(b.time));
const events = [];
for (const event of rawEvents) {
  let duplicate = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const previous = events[index];
    const elapsedS = (Date.parse(event.time) - Date.parse(previous.time)) / 1000;
    if (previous.file !== event.file || elapsedS > 12) break;
    if (distance(previous, event) <= 25) { duplicate = index; break; }
  }
  if (duplicate < 0) events.push(event);
  else if (event.offsetM < events[duplicate].offsetM) events[duplicate] = event;
}

function stats(selected) {
  const stopped = selected.filter((event) => event.stopped);
  const losses = selected.map((event) => event.lossS).sort((a, b) => a - b);
  return {
    count: selected.length,
    stopped: stopped.length,
    stopProbability: Number((stopped.length / Math.max(1, selected.length)).toFixed(3)),
    meanLossS: Number((selected.reduce((sum, event) => sum + event.lossS, 0) / Math.max(1, selected.length)).toFixed(1)),
    medianLossS: Number((losses[Math.floor(losses.length / 2)] ?? 0).toFixed(1)),
    p90LossS: Number((losses[Math.floor(losses.length * 0.9)] ?? 0).toFixed(1)),
  };
}

const groups = {};
for (const stopSign of [false, true]) {
  for (const junction of ['T-head', 'ordinary']) {
    for (const direction of ['straight', 'left', 'right']) {
      for (const roadContext of ['ordinary', 'merge-to-major', 'turn-from-major']) {
        const key = `${stopSign ? 'stop' : 'uncontrolled'}:${junction}:${direction}:${roadContext}`;
        const selected = events.filter((event) => !event.signal && event.stopSign === stopSign && event.junction === junction
          && event.direction === direction && event.roadContext === roadContext);
        if (selected.length) groups[key] = stats(selected);
      }
    }
  }
}

const output = {
  generatedAt: new Date().toISOString(),
  sourceFiles: rides.map((ride) => ride.file),
  eventCount: events.length,
  overall: stats(events),
  groups,
  events,
};
const outputFile = process.argv[2] ?? path.join(resourceDir, 'ride-junction-analysis.json');
fs.writeFileSync(outputFile, JSON.stringify(output, null, 2));
console.log(JSON.stringify({ ...output, events: undefined }, null, 2));
