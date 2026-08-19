import type { Coordinate, RouteCandidate } from './types';

const escapeXml = (value: string) =>
  value.replace(/[<>&'\"]/g, (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char]!);

export function createGpx(route: RouteCandidate, points: Coordinate[]): string {
  const waypointNames = points.map((_, index) =>
    index === 0 ? 'Start' : index === points.length - 1 ? 'Goal' : `Via ${index}`,
  );
  const waypoints = points
    .map((point, index) => `  <wpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}"><name>${waypointNames[index]}</name></wpt>`)
    .join('\n');
  const trackpoints = route.coordinates
    .map(([lon, lat, elevation]) => `      <trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><ele>${elevation.toFixed(1)}</ele></trkpt>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Route Clear" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(route.name)}</name><time>${new Date().toISOString()}</time></metadata>
${waypoints}
  <trk>
    <name>${escapeXml(route.name)}</name>
    <trkseg>
${trackpoints}
    </trkseg>
  </trk>
</gpx>`;
}

export function downloadGpx(route: RouteCandidate, points: Coordinate[]) {
  const blob = new Blob([createGpx(route, points)], { type: 'application/gpx+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const stamp = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date()).replace(/[-: ]/g, '').slice(0, 12);
  anchor.href = url;
  anchor.download = `route-clear-${stamp}.gpx`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
