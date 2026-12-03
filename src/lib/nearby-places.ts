import type { RoutePoint } from './route-deviation';

const EARTH_RADIUS_METERS = 6371000;

function computeDistanceMeters(a: RoutePoint, b: RoutePoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type NearbyServiceKind = 'police' | 'hospital';

export type NearbyPlaceResult = {
  id: string;
  kind: NearbyServiceKind;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  distanceMeters: number;
  phone: string | null;
  source: 'overpass' | 'nominatim';
};

function sanitizePhoneValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const first = raw.split(/[;,]/)[0]?.trim() || '';
  const cleaned = first.replace(/[^\d+\-() ]/g, '').trim();
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 3) return null;
  return cleaned;
}

function buildAddressFromOsmTags(tags: Record<string, unknown>): string {
  if (typeof tags['addr:full'] === 'string' && tags['addr:full'].trim()) {
    return tags['addr:full'].trim();
  }
  const parts = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:neighbourhood'] || tags['addr:suburb'] || tags['addr:locality'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:district'],
    tags['addr:state'],
    tags['addr:postcode'],
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim());

  const unique = Array.from(new Set(parts));
  return unique.length > 0 ? unique.join(', ') : 'Address not listed in OpenStreetMap';
}

export function parseOverpassNearbyResponse(
  payload: unknown,
  origin: RoutePoint,
  kind: NearbyServiceKind
): NearbyPlaceResult[] {
  if (!payload || typeof payload !== 'object') return [];
  const elements = (payload as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return [];

  const results: NearbyPlaceResult[] = [];
  const seen = new Set<string>();

  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    const item = el as {
      type?: string;
      id?: number | string;
      lat?: number;
      lon?: number;
      center?: { lat?: number; lon?: number };
      tags?: Record<string, unknown>;
    };

    const lat = typeof item.lat === 'number' ? item.lat : item.center?.lat;
    const lon = typeof item.lon === 'number' ? item.lon : item.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      continue;
    }

    const tags = item.tags || {};
    const nameRaw =
      (typeof tags.name === 'string' && tags.name.trim()) ||
      (typeof tags['name:en'] === 'string' && tags['name:en'].trim()) ||
      (typeof tags.official_name === 'string' && tags.official_name.trim()) ||
      (kind === 'police' ? 'Police Station' : 'Hospital');

    const address = buildAddressFromOsmTags(tags);
    const phone =
      sanitizePhoneValue(tags.phone) ||
      sanitizePhoneValue(tags['contact:phone']) ||
      sanitizePhoneValue(tags.mobile) ||
      sanitizePhoneValue(tags['contact:mobile']) ||
      sanitizePhoneValue(tags['emergency:phone']);

    const dedupKey = `${nameRaw.toLowerCase()}:${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const distanceMeters = Math.round(computeDistanceMeters(origin, { latitude: lat, longitude: lon }));

    results.push({
      id: `${kind}_${item.type || 'node'}_${String(item.id ?? results.length)}`,
      kind,
      name: nameRaw,
      address,
      latitude: lat,
      longitude: lon,
      distanceMeters,
      phone,
      source: 'overpass',
    });
  }

  results.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return results.slice(0, 15);
}

export function parseNominatimNearbyResponse(
  payload: unknown,
  origin: RoutePoint,
  kind: NearbyServiceKind
): NearbyPlaceResult[] {
  if (!Array.isArray(payload)) return [];
  const results: NearbyPlaceResult[] = [];
  const seen = new Set<string>();

  for (const rawItem of payload) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, unknown>;
    const lat = Number(item.lat);
    const lon = Number(item.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const displayName =
      typeof item.display_name === 'string' && item.display_name.trim()
        ? item.display_name.trim()
        : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    const primaryName =
      (typeof item.name === 'string' && item.name.trim()) ||
      displayName.split(',')[0]?.trim() ||
      (kind === 'police' ? 'Police Station' : 'Hospital');

    const extratags =
      item.extratags && typeof item.extratags === 'object'
        ? (item.extratags as Record<string, unknown>)
        : {};
    const phone =
      sanitizePhoneValue(extratags.phone) ||
      sanitizePhoneValue(extratags['contact:phone']) ||
      sanitizePhoneValue(extratags.mobile) ||
      sanitizePhoneValue(extratags['contact:mobile']);

    const dedupKey = `${primaryName.toLowerCase()}:${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const distanceMeters = Math.round(computeDistanceMeters(origin, { latitude: lat, longitude: lon }));
    results.push({
      id: `${kind}_nom_${String(item.place_id ?? results.length)}`,
      kind,
      name: primaryName,
      address: displayName,
      latitude: lat,
      longitude: lon,
      distanceMeters,
      phone,
      source: 'nominatim',
    });
  }

  results.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return results.slice(0, 15);
}

export async function searchNearbyEmergencyPlaces(
  origin: RoutePoint,
  kind: NearbyServiceKind,
  options: {
    radiusMeters?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<NearbyPlaceResult[]> {
  const fetcher = options.fetchImpl ?? fetch;
  const radius = options.radiusMeters ?? 6000;
  const amenity = kind === 'police' ? 'police' : 'hospital';
  const query = `[out:json][timeout:12];(nwr["amenity"="${amenity}"](around:${radius},${origin.latitude.toFixed(6)},${origin.longitude.toFixed(6)}););out center tags;`;

  let primaryError: Error | null = null;

  try {
    const controller = typeof AbortController !== 'undefined' && !options.signal ? new AbortController() : null;
    const timeout = controller ? setTimeout(() => controller.abort(), 12000) : null;
    try {
      const res = await fetcher('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': 'SafeNestSafetyApp/1.0',
        },
        body: `data=${encodeURIComponent(query)}`,
        ...(options.signal ? { signal: options.signal } : controller ? { signal: controller.signal } : {}),
      });

      if (res.ok) {
        const json = (await res.json()) as unknown;
        const parsed = parseOverpassNearbyResponse(json, origin, kind);
        if (parsed.length > 0) {
          return parsed;
        }
      } else {
        primaryError = new Error(`Nearby search server returned HTTP ${res.status}.`);
      }
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } catch (err) {
    if (options.signal?.aborted) throw err;
    primaryError = err instanceof Error ? err : new Error('Network error reaching Overpass API.');
  }

  // Fallback to Nominatim bounded search around user's real GPS position
  const delta = 0.08;
  const viewbox = `${(origin.longitude - delta).toFixed(4)},${(origin.latitude + delta).toFixed(4)},${(origin.longitude + delta).toFixed(4)},${(origin.latitude - delta).toFixed(4)}`;
  const nomParams = new URLSearchParams({
    format: 'jsonv2',
    addressdetails: '1',
    extratags: '1',
    limit: '12',
    bounded: '1',
    viewbox,
    q: kind === 'police' ? 'police station' : 'hospital',
  });

  try {
    const res = await fetcher(`https://nominatim.openstreetmap.org/search?${nomParams.toString()}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SafeNestSafetyApp/1.0',
      },
      ...(options.signal ? { signal: options.signal } : {}),
    });

    if (!res.ok) {
      throw new Error(`Nearby lookup unavailable (HTTP ${res.status}).`);
    }

    const json = (await res.json()) as unknown;
    return parseNominatimNearbyResponse(json, origin, kind);
  } catch (fallbackErr) {
    if (options.signal?.aborted) throw fallbackErr;
    throw (
      primaryError ??
      (fallbackErr instanceof Error ? fallbackErr : new Error('Unable to search nearby emergency services.'))
    );
  }
}

export function buildPlaceDirectionsUrl(place: Pick<NearbyPlaceResult, 'latitude' | 'longitude' | 'name'>): string {
  const dest = `${place.latitude},${place.longitude}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}
