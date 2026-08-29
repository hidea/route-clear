import { useEffect, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MapLibreMap } from 'maplibre-gl';
import type { Coordinate, RouteCandidate } from './types';
import type { GeocodingResult } from './geocoding';

type Props = {
  points: Coordinate[];
  routes: RouteCandidate[];
  selectedRouteId?: string;
  searchedLocation?: GeocodingResult;
  pointsDraggable?: boolean;
  onMapPoint: (point: Coordinate) => void;
  onMovePoint: (index: number, point: Coordinate) => void;
};

const emptyCollection = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

export function MapView({ points, routes, selectedRouteId, searchedLocation, pointsDraggable = true, onMapPoint, onMovePoint }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const callbackRef = useRef(onMapPoint);
  const moveCallbackRef = useRef(onMovePoint);
  callbackRef.current = onMapPoint;
  moveCallbackRef.current = onMovePoint;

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
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    map.on('click', (event) => callbackRef.current({ lat: event.lngLat.lat, lon: event.lngLat.lng }));
    map.on('load', () => {
      map.addSource('routes', { type: 'geojson', data: emptyCollection() });
      map.addLayer({ id: 'routes-shadow', type: 'line', source: 'routes', paint: { 'line-color': '#0c4466', 'line-width': 8, 'line-opacity': 0.25 } });
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', paint: { 'line-color': ['case', ['get', 'selected'], '#0d849d', '#013aa2'], 'line-width': ['case', ['get', 'selected'], 5, 3], 'line-opacity': ['case', ['get', 'selected'], 1, 0.55] } });
      setReady(true);
    });
    mapRef.current = map;
    return () => map.remove();
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers: maplibregl.Marker[] = points.map((point, index) => {
      const markerType = index === 0 ? 'start' : index === points.length - 1 ? 'goal' : 'via';
      const color = getComputedStyle(document.documentElement).getPropertyValue(`--point-${markerType}`).trim();
      const marker = new maplibregl.Marker({ color, scale: 0.72, draggable: pointsDraggable }).setLngLat([point.lon, point.lat]).addTo(map);
      marker.on('dragend', () => {
        const location = marker.getLngLat();
        moveCallbackRef.current(index, { lat: location.lat, lon: location.lng });
      });
      const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('x', '13.5');
      label.setAttribute('y', '13.5');
      label.setAttribute('text-anchor', 'middle');
      label.setAttribute('dominant-baseline', 'central');
      label.setAttribute('fill', '#173847');
      label.setAttribute('font-size', '10');
      label.setAttribute('font-weight', '900');
      label.textContent = markerType === 'start' ? 'S' : markerType === 'goal' ? 'G' : String(index);
      marker.getElement().querySelector('svg')?.append(label);
      marker.getElement().setAttribute('aria-label', `${markerType === 'start' ? '始点' : markerType === 'goal' ? '終点' : `経由地点${index}`}${pointsDraggable ? '。ドラッグして移動' : ''}`);
      if (pointsDraggable) marker.getElement().setAttribute('title', 'ドラッグして地点を移動');
      return marker;
    });
    return () => markers.forEach((marker) => marker.remove());
  }, [points, pointsDraggable]);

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

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !searchedLocation) return;
    if (searchedLocation.bounds) {
      map.fitBounds(searchedLocation.bounds, { padding: 90, maxZoom: 16, duration: 650 });
    } else {
      map.flyTo({ center: [searchedLocation.point.lon, searchedLocation.point.lat], zoom: 15, duration: 650 });
    }
  }, [searchedLocation]);

  return <div ref={container} className="map" aria-label="ルート選択地図" />;
}
