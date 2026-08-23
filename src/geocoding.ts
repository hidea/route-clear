import type { Coordinate } from './types';

export type GeocodingResult = {
  id: string;
  label: string;
  point: Coordinate;
  bounds?: [[number, number], [number, number]];
};

type NominatimResult = {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  boundingbox?: [string, string, string, string];
};

export async function searchJapaneseAddress(query: string, signal?: AbortSignal): Promise<GeocodingResult[]> {
  const normalized = query.trim();
  if (!normalized) return [];

  const parameters = new URLSearchParams({
    q: normalized,
    format: 'jsonv2',
    countrycodes: 'jp',
    'accept-language': 'ja',
    addressdetails: '1',
    limit: '5',
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${parameters}`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`住所検索に失敗しました (${response.status})`);

  const results = await response.json() as NominatimResult[];
  return results.flatMap((result) => {
    const lat = Number(result.lat);
    const lon = Number(result.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
    const bounds = result.boundingbox?.map(Number);
    return [{
      id: String(result.place_id),
      label: result.display_name,
      point: { lat, lon },
      bounds: bounds?.length === 4 && bounds.every(Number.isFinite)
        ? [[bounds[2], bounds[0]], [bounds[3], bounds[1]]] as [[number, number], [number, number]]
        : undefined,
    }];
  });
}
