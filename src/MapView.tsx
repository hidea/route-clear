import { useEffect, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl';
import type { Coordinate, RouteCandidate } from './types';

type Props = {
  points: Coordinate[];
  routes: RouteCandidate[];
  selectedRouteId?: string;
  onMapPoint: (point: Coordinate) => void;
};

const emptyCollection = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

export function MapView({ points, routes, selectedRouteId, onMapPoint }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const callbackRef = useRef(onMapPoint);
  callbackRef.current = onMapPoint;

  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      center: [137.2, 36.2], zoom: 4.2,
      style: {
        version: 8,
        sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, attribution: '© OpenStreetMap contributors' } },
        layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
      },
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.on('click', (event) => callbackRef.current({ lat: event.lngLat.lat, lon: event.lngLat.lng }));
    map.on('load', () => {
      map.addSource('routes', { type: 'geojson', data: emptyCollection() });
      map.addLayer({ id: 'routes-shadow', type: 'line', source: 'routes', paint: { 'line-color': '#102019', 'line-width': 8, 'line-opacity': 0.25 } });
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', paint: { 'line-color': ['case', ['get', 'selected'], '#f26b38', '#7c9487'], 'line-width': ['case', ['get', 'selected'], 5, 3], 'line-opacity': ['case', ['get', 'selected'], 1, 0.65] } });
      setReady(true);
    });
    mapRef.current = map;
    return () => map.remove();
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers: maplibregl.Marker[] = points.map((point, index) => {
      const element = document.createElement('div');
      element.className = `map-marker ${index === 0 ? 'start' : 'goal'}`;
      element.textContent = index === 0 ? 'S' : index === points.length - 1 ? 'G' : String(index);
      return new maplibregl.Marker({ element }).setLngLat([point.lon, point.lat]).addTo(map);
    });
    return () => markers.forEach((marker) => marker.remove());
  }, [points]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.isStyleLoaded()) return;
    const source = map.getSource('routes') as GeoJSONSource | undefined;
    source?.setData({
      type: 'FeatureCollection',
      features: routes.map((route) => ({
        type: 'Feature', properties: { id: route.id, selected: route.id === selectedRouteId },
        geometry: { type: 'LineString', coordinates: route.coordinates.map(([lon, lat]) => [lon, lat]) },
      })),
    });
    if (routes.length) {
      const bounds = new maplibregl.LngLatBounds();
      routes[0].coordinates.forEach(([lon, lat]) => bounds.extend([lon, lat]));
      map.fitBounds(bounds, { padding: 50, duration: 700 });
    }
  }, [ready, routes, selectedRouteId]);

  return <div ref={container} className="map" aria-label="ルート選択地図" />;
}
