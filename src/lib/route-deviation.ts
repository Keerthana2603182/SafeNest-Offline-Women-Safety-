export type RoutePoint = {
  latitude: number;
  longitude: number;
};

export type GeocodedPlace = {
  label: string;
  name?: string;
  area?: string;
  address?: string;
  latitude: number;
  longitude: number;
  source: 'gps' | 'coordinates' | 'nominatim' | 'photon';
};

export type PlannedRoute = {
  pickup: GeocodedPlace;
  destination: GeocodedPlace;
  polyline: RoutePoint[];
  distanceMeters: number;
  durationSeconds: number;
  provider: 'osrm' | 'direct_fallback';
  summary: string;
  fetchedAt: number;
};

export type GpsSample = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed?: number | null;
  timestamp: number;
};

export type DeviationConfig = {
  corridorThresholdMeters: number;
  rejoinHysteresisFactor: number;
  maxAccuracyMeters: number;
  maxJumpSpeedMps: number;
  minConsecutiveOffRoute: number;
  sustainedOffRouteMs: number;
  confirmationWindowSeconds: number;
  cooldownAfterSafeMs: number;
};

export type DeviationStatus =
  | 'on_route'
  | 'drifting'
  | 'awaiting_confirmation'
  | 'acknowledged_safe'
  | 'escalated';

export type DeviationMonitorState = {
  status: DeviationStatus;
  distanceMeters: number;
  consecutiveOffRouteCount: number;
  firstOffRouteAt: number | null;
  detectedAt: number | null;
  confirmationDeadline: number | null;
  resolvedAt: number | null;
  escalatedAt: number | null;
  cooldownUntil: number | null;
  eventId: string | null;
  lastValidSample: GpsSample | null;
  escalationDispatched: boolean;
};

export type DeviationEvaluationResult = {
  state: DeviationMonitorState;
  ignoredReason: 'low_accuracy' | 'speed_spike_suspect' | 'invalid_route' | null;
  rawDistanceMeters: number | null;
  shouldPromptUser: boolean;
  shouldEscalate: boolean;
};

export const DEFAULT_DEVIATION_CONFIG: DeviationConfig = {
  corridorThresholdMeters: 150,
  rejoinHysteresisFactor: 0.85,
  maxAccuracyMeters: 65,
  maxJumpSpeedMps: 60,
  minConsecutiveOffRoute: 3,
  sustainedOffRouteMs: 20_000,
  confirmationWindowSeconds: 45,
  cooldownAfterSafeMs: 90_000,
};

const EARTH_RADIUS_METERS = 6371000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineDistanceMeters(a: RoutePoint, b: RoutePoint): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLng = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Computes minimum geodesic distance in meters from point P to segment AB
 * using local equirectangular tangent-plane projection.
 */
export function distanceToSegmentMeters(
  p: RoutePoint,
  a: RoutePoint,
  b: RoutePoint
): { distanceMeters: number; projection: RoutePoint; t: number } {
  const refLatRad = toRadians((a.latitude + b.latitude) / 2);
  const cosLat = Math.cos(refLatRad);

  const ax = toRadians(a.longitude) * EARTH_RADIUS_METERS * cosLat;
  const ay = toRadians(a.latitude) * EARTH_RADIUS_METERS;
  const bx = toRadians(b.longitude) * EARTH_RADIUS_METERS * cosLat;
  const by = toRadians(b.latitude) * EARTH_RADIUS_METERS;
  const px = toRadians(p.longitude) * EARTH_RADIUS_METERS * cosLat;
  const py = toRadians(p.latitude) * EARTH_RADIUS_METERS;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  if (lenSq < 1e-6) {
    return {
      distanceMeters: haversineDistanceMeters(p, a),
      projection: a,
      t: 0,
    };
  }

  const rawT = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const projX = ax + t * dx;
  const projY = ay + t * dy;

  const dist = Math.hypot(px - projX, py - projY);
  return {
    distanceMeters: dist,
    projection: {
      latitude: a.latitude + t * (b.latitude - a.latitude),
      longitude: a.longitude + t * (b.longitude - a.longitude),
    },
    t,
  };
}

export function distanceToPolylineMeters(
  point: RoutePoint,
  polyline: RoutePoint[]
): {
  distanceMeters: number;
  nearestSegmentIndex: number;
  closestPoint: RoutePoint;
  routeProgressRatio: number;
} {
  if (!Array.isArray(polyline) || polyline.length === 0) {
    return {
      distanceMeters: 0,
      nearestSegmentIndex: 0,
      closestPoint: point,
      routeProgressRatio: 0,
    };
  }

  if (polyline.length === 1) {
    return {
      distanceMeters: haversineDistanceMeters(point, polyline[0]),
      nearestSegmentIndex: 0,
      closestPoint: polyline[0],
      routeProgressRatio: 0,
    };
  }

  let bestDistance = Infinity;
  let bestIdx = 0;
  let bestPoint = polyline[0];
  let bestT = 0;

  for (let i = 0; i < polyline.length - 1; i++) {
    const seg = distanceToSegmentMeters(point, polyline[i], polyline[i + 1]);
    if (seg.distanceMeters < bestDistance) {
      bestDistance = seg.distanceMeters;
      bestIdx = i;
      bestPoint = seg.projection;
      bestT = seg.t;
    }
  }

  const ratio = Math.min(1, Math.max(0, (bestIdx + bestT) / (polyline.length - 1)));
  return {
    distanceMeters: Math.round(bestDistance * 10) / 10,
    nearestSegmentIndex: bestIdx,
    closestPoint: bestPoint,
    routeProgressRatio: ratio,
  };
}

/**
 * Ramer-Douglas-Peucker simplification + vertex cap so road geometry stays
 * geometrically faithful while fitting comfortably in Firebase RTDB payloads.
 */
export function simplifyPolyline(
  points: RoutePoint[],
  toleranceMeters = 20,
  maxPoints = 80
): RoutePoint[] {
  if (points.length <= 2) return points.slice();

  function rdp(slice: RoutePoint[], eps: number): RoutePoint[] {
    if (slice.length <= 2) return slice;
    let maxDist = -1;
    let index = 0;
    const first = slice[0];
    const last = slice[slice.length - 1];

    for (let i = 1; i < slice.length - 1; i++) {
      const d = distanceToSegmentMeters(slice[i], first, last).distanceMeters;
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }

    if (maxDist > eps) {
      const left = rdp(slice.slice(0, index + 1), eps);
      const right = rdp(slice.slice(index), eps);
      return left.slice(0, left.length - 1).concat(right);
    }
    return [first, last];
  }

  let simplified = rdp(points, toleranceMeters);
  if (simplified.length > maxPoints) {
    const step = (simplified.length - 1) / (maxPoints - 1);
    const capped: RoutePoint[] = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      capped.push(simplified[Math.round(i * step)]);
    }
    capped.push(simplified[simplified.length - 1]);
    simplified = capped;
  }
  return simplified;
}

export function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 min';
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const remMins = totalMinutes % 60;
  return remMins > 0 ? `${hours} hr ${remMins} min` : `${hours} hr`;
}

export function parseCoordinateString(input: string): RoutePoint | null {
  const match = input.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }
  return { latitude, longitude };
}

export function parseNominatimResults(payload: unknown): GeocodedPlace[] {
  if (!Array.isArray(payload)) return [];
  const results: GeocodedPlace[] = [];
  for (const item of payload) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const lat = Number(raw.lat);
    const lon = Number(raw.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const displayName =
      typeof raw.display_name === 'string' && raw.display_name.trim()
        ? raw.display_name.trim()
        : `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    const addr =
      raw.address && typeof raw.address === 'object'
        ? (raw.address as Record<string, unknown>)
        : {};
    const firstSegment = displayName.split(',')[0]?.trim();
    const rawName =
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : firstSegment || displayName;
    const areaParts = [
      addr.neighbourhood,
      addr.suburb,
      addr.city_district,
      addr.town || addr.city || addr.county,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim());
    const area = Array.from(new Set(areaParts)).join(', ');

    results.push({
      label: displayName,
      name: rawName,
      ...(area ? { area } : {}),
      address: displayName,
      latitude: lat,
      longitude: lon,
      source: 'nominatim',
    });
  }
  return results;
}

export function parsePhotonResults(payload: unknown): GeocodedPlace[] {
  if (!payload || typeof payload !== 'object') return [];
  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features)) return [];

  const results: GeocodedPlace[] = [];
  const seen = new Set<string>();

  for (const feature of features) {
    if (!feature || typeof feature !== 'object') continue;
    const f = feature as {
      geometry?: { coordinates?: unknown };
      properties?: Record<string, unknown>;
    };
    const coords = f.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const props = f.properties || {};
    const str = (key: string) =>
      typeof props[key] === 'string' && String(props[key]).trim().length > 0
        ? String(props[key]).trim()
        : '';

    const streetLine = [str('housenumber'), str('street')].filter(Boolean).join(' ');
    const primaryName = str('name') || streetLine || str('locality') || str('district') || str('city');
    if (!primaryName) continue;

    const areaParts = Array.from(
      new Set([str('locality'), str('district'), str('city'), str('state')].filter(Boolean))
    );
    const area = areaParts.join(', ');
    const fullParts = Array.from(
      new Set([primaryName, streetLine !== primaryName ? streetLine : '', ...areaParts, str('country')].filter(Boolean))
    );
    const label = fullParts.join(', ');
    const dedupKey = `${label.toLowerCase()}:${lat.toFixed(4)},${lon.toFixed(4)}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    results.push({
      label,
      name: primaryName,
      ...(area ? { area } : {}),
      address: label,
      latitude: lat,
      longitude: lon,
      source: 'photon',
    });
  }

  return results;
}

export async function autocompletePlaces(
  query: string,
  options: {
    biasCoords?: RoutePoint | null;
    limit?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<GeocodedPlace[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const direct = parseCoordinateString(trimmed);
  if (direct) {
    return [
      {
        label: `${direct.latitude.toFixed(5)}, ${direct.longitude.toFixed(5)}`,
        name: 'Exact GPS Coordinates',
        address: `${direct.latitude.toFixed(5)}, ${direct.longitude.toFixed(5)}`,
        latitude: direct.latitude,
        longitude: direct.longitude,
        source: 'coordinates',
      },
    ];
  }

  const fetcher = options.fetchImpl ?? fetch;
  const limit = String(options.limit ?? 6);
  const photonParams = new URLSearchParams({
    q: trimmed,
    limit,
    lang: 'en',
  });
  if (options.biasCoords) {
    photonParams.set('lat', options.biasCoords.latitude.toFixed(5));
    photonParams.set('lon', options.biasCoords.longitude.toFixed(5));
  }

  let primaryError: Error | null = null;
  try {
    const res = await fetcher(`https://photon.komoot.io/api/?${photonParams.toString()}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SafeNestSafetyApp/1.0',
      },
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (res.ok) {
      const json = (await res.json()) as unknown;
      const parsed = parsePhotonResults(json);
      if (parsed.length > 0) {
        return parsed;
      }
    } else {
      primaryError = new Error(`Search service returned HTTP ${res.status}.`);
    }
  } catch (err) {
    if (options.signal?.aborted) {
      throw err;
    }
    primaryError = err instanceof Error ? err : new Error('Location search network error.');
  }

  // Fallback to Nominatim for exact address or regional lookups
  try {
    return await geocodePlace(trimmed, {
      biasCoords: options.biasCoords,
      fetchImpl: fetcher,
      signal: options.signal,
    });
  } catch (fallbackErr) {
    if (options.signal?.aborted) {
      throw fallbackErr;
    }
    throw primaryError ?? (fallbackErr instanceof Error ? fallbackErr : new Error('Unable to search places.'));
  }
}

export async function geocodePlace(
  query: string,
  options: {
    biasCoords?: RoutePoint | null;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<GeocodedPlace[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const direct = parseCoordinateString(trimmed);
  if (direct) {
    return [
      {
        label: `${direct.latitude.toFixed(5)}, ${direct.longitude.toFixed(5)}`,
        name: 'Exact GPS Coordinates',
        address: `${direct.latitude.toFixed(5)}, ${direct.longitude.toFixed(5)}`,
        latitude: direct.latitude,
        longitude: direct.longitude,
        source: 'coordinates',
      },
    ];
  }

  const fetcher = options.fetchImpl ?? fetch;
  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '5',
    addressdetails: '1',
    q: trimmed,
  });

  if (options.biasCoords) {
    const { latitude, longitude } = options.biasCoords;
    const viewbox = `${(longitude - 0.35).toFixed(4)},${(latitude + 0.35).toFixed(4)},${(longitude + 0.35).toFixed(4)},${(latitude - 0.35).toFixed(4)}`;
    params.set('viewbox', viewbox);
  }

  const res = await fetcher(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'SafeNestSafetyApp/1.0',
    },
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!res.ok) {
    throw new Error(`Geocoding service unavailable (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as unknown;
  return parseNominatimResults(data);
}

export function parseOsrmRouteResponse(
  payload: unknown,
  pickup: GeocodedPlace,
  destination: GeocodedPlace,
  nowMs = Date.now()
): PlannedRoute {
  const data = payload as {
    code?: string;
    routes?: {
      distance?: number;
      duration?: number;
      legs?: { summary?: string }[];
      geometry?: { type?: string; coordinates?: [number, number][] };
    }[];
  };

  if (!data || data.code !== 'Ok' || !Array.isArray(data.routes) || data.routes.length === 0) {
    throw new Error('No drivable/walkable road route returned between pickup and destination.');
  }

  const primary = data.routes[0];
  const rawCoords = primary.geometry?.coordinates;
  if (!Array.isArray(rawCoords) || rawCoords.length < 2) {
    throw new Error('Route geometry missing path coordinates.');
  }

  const points: RoutePoint[] = rawCoords
    .filter((pair) => Array.isArray(pair) && pair.length >= 2)
    .map(([lng, lat]) => ({ latitude: Number(lat), longitude: Number(lng) }))
    .filter((pt) => Number.isFinite(pt.latitude) && Number.isFinite(pt.longitude));

  const polyline = simplifyPolyline(points, 18, 80);
  const distanceMeters = Number(primary.distance) || haversineDistanceMeters(pickup, destination);
  const durationSeconds = Number(primary.duration) || Math.round(distanceMeters / 8.5);
  const legSummary = primary.legs?.find((l) => l?.summary)?.summary || `${formatDistanceMeters(distanceMeters)} via roads`;

  return {
    pickup,
    destination,
    polyline,
    distanceMeters: Math.round(distanceMeters),
    durationSeconds: Math.round(durationSeconds),
    provider: 'osrm',
    summary: legSummary,
    fetchedAt: nowMs,
  };
}

export async function fetchPlannedRoute(
  pickup: GeocodedPlace,
  destination: GeocodedPlace,
  options: {
    profile?: 'driving' | 'foot';
    fetchImpl?: typeof fetch;
  } = {}
): Promise<PlannedRoute> {
  const profile = options.profile ?? 'driving';
  const fetcher = options.fetchImpl ?? fetch;
  const coordsPath = `${pickup.longitude},${pickup.latitude};${destination.longitude},${destination.latitude}`;
  const url = `https://router.project-osrm.org/route/v1/${profile}/${coordsPath}?overview=full&geometries=geojson&steps=false`;

  const res = await fetcher(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Route calculation server returned HTTP ${res.status}.`);
  }

  const json = (await res.json()) as unknown;
  return parseOsrmRouteResponse(json, pickup, destination);
}

export function createInitialDeviationState(): DeviationMonitorState {
  return {
    status: 'on_route',
    distanceMeters: 0,
    consecutiveOffRouteCount: 0,
    firstOffRouteAt: null,
    detectedAt: null,
    confirmationDeadline: null,
    resolvedAt: null,
    escalatedAt: null,
    cooldownUntil: null,
    eventId: null,
    lastValidSample: null,
    escalationDispatched: false,
  };
}

export function evaluateDeviationSample(
  prevState: DeviationMonitorState,
  sample: GpsSample,
  polyline: RoutePoint[],
  configOverrides: Partial<DeviationConfig> = {}
): DeviationEvaluationResult {
  const cfg: DeviationConfig = { ...DEFAULT_DEVIATION_CONFIG, ...configOverrides };

  if (!Array.isArray(polyline) || polyline.length < 2) {
    return {
      state: prevState,
      ignoredReason: 'invalid_route',
      rawDistanceMeters: null,
      shouldPromptUser: false,
      shouldEscalate: false,
    };
  }

  // 1. Filter noisy/low-accuracy GPS readings (e.g. coarse cell/Wi-Fi jumps)
  if (sample.accuracy !== null && sample.accuracy > cfg.maxAccuracyMeters) {
    if (
      prevState.status === 'awaiting_confirmation' &&
      prevState.confirmationDeadline !== null &&
      sample.timestamp >= prevState.confirmationDeadline
    ) {
      return {
        state: escalateDeviationNow(prevState, sample.timestamp),
        ignoredReason: 'low_accuracy',
        rawDistanceMeters: null,
        shouldPromptUser: false,
        shouldEscalate: !prevState.escalationDispatched,
      };
    }
    return {
      state: prevState,
      ignoredReason: 'low_accuracy',
      rawDistanceMeters: null,
      shouldPromptUser: false,
      shouldEscalate: false,
    };
  }

  // 2. Reject single-sample impossible speed spikes on the first off-route jump
  if (prevState.lastValidSample && prevState.consecutiveOffRouteCount === 0) {
    const dtSeconds = (sample.timestamp - prevState.lastValidSample.timestamp) / 1000;
    if (dtSeconds > 0 && dtSeconds < 30) {
      const jumpDist = haversineDistanceMeters(prevState.lastValidSample, sample);
      if (jumpDist / dtSeconds > cfg.maxJumpSpeedMps) {
        return {
          state: prevState,
          ignoredReason: 'speed_spike_suspect',
          rawDistanceMeters: null,
          shouldPromptUser: false,
          shouldEscalate: false,
        };
      }
    }
  }

  const distInfo = distanceToPolylineMeters(sample, polyline);
  const rawDistance = distInfo.distanceMeters;
  const rejoinLimit = cfg.corridorThresholdMeters * cfg.rejoinHysteresisFactor;
  const baseWithSample: DeviationMonitorState = {
    ...prevState,
    distanceMeters: rawDistance,
    lastValidSample: sample,
  };

  // Preserve escalated state once escalated
  if (prevState.status === 'escalated') {
    return {
      state: baseWithSample,
      ignoredReason: null,
      rawDistanceMeters: rawDistance,
      shouldPromptUser: false,
      shouldEscalate: false,
    };
  }

  // Cooldown after user explicitly confirmed they are safe on an intentional detour
  if (
    prevState.status === 'acknowledged_safe' &&
    prevState.cooldownUntil !== null &&
    sample.timestamp < prevState.cooldownUntil
  ) {
    if (rawDistance <= rejoinLimit) {
      return {
        state: {
          ...baseWithSample,
          status: 'on_route',
          consecutiveOffRouteCount: 0,
          firstOffRouteAt: null,
          cooldownUntil: null,
        },
        ignoredReason: null,
        rawDistanceMeters: rawDistance,
        shouldPromptUser: false,
        shouldEscalate: false,
      };
    }
    return {
      state: baseWithSample,
      ignoredReason: null,
      rawDistanceMeters: rawDistance,
      shouldPromptUser: false,
      shouldEscalate: false,
    };
  }

  // 3. Rejoined or still inside planned route corridor
  const insideCorridor =
    prevState.status === 'on_route'
      ? rawDistance <= cfg.corridorThresholdMeters
      : rawDistance <= rejoinLimit;

  if (insideCorridor) {
    return {
      state: {
        ...baseWithSample,
        status: 'on_route',
        consecutiveOffRouteCount: 0,
        firstOffRouteAt: null,
        confirmationDeadline: null,
        resolvedAt: prevState.status === 'awaiting_confirmation' ? sample.timestamp : prevState.resolvedAt,
      },
      ignoredReason: null,
      rawDistanceMeters: rawDistance,
      shouldPromptUser: false,
      shouldEscalate: false,
    };
  }

  // 4. Already awaiting user confirmation -> escalate automatically if window expired
  if (prevState.status === 'awaiting_confirmation') {
    if (
      prevState.confirmationDeadline !== null &&
      sample.timestamp >= prevState.confirmationDeadline
    ) {
      return {
        state: escalateDeviationNow(baseWithSample, sample.timestamp),
        ignoredReason: null,
        rawDistanceMeters: rawDistance,
        shouldPromptUser: false,
        shouldEscalate: !prevState.escalationDispatched,
      };
    }
    return {
      state: baseWithSample,
      ignoredReason: null,
      rawDistanceMeters: rawDistance,
      shouldPromptUser: false,
      shouldEscalate: false,
    };
  }

  // 5. Increment consecutive & temporal drift counters before prompting
  const nextCount = prevState.consecutiveOffRouteCount + 1;
  const firstAt = prevState.firstOffRouteAt ?? sample.timestamp;
  const sustainedMs = sample.timestamp - firstAt;

  if (nextCount >= cfg.minConsecutiveOffRoute && sustainedMs >= cfg.sustainedOffRouteMs) {
    const deadline = sample.timestamp + cfg.confirmationWindowSeconds * 1000;
    const eventId = prevState.eventId || `dev_${sample.timestamp}`;
    return {
      state: {
        ...baseWithSample,
        status: 'awaiting_confirmation',
        consecutiveOffRouteCount: nextCount,
        firstOffRouteAt: firstAt,
        detectedAt: sample.timestamp,
        confirmationDeadline: deadline,
        eventId,
        escalationDispatched: false,
      },
      ignoredReason: null,
      rawDistanceMeters: rawDistance,
      shouldPromptUser: true,
      shouldEscalate: false,
    };
  }

  return {
    state: {
      ...baseWithSample,
      status: 'drifting',
      consecutiveOffRouteCount: nextCount,
      firstOffRouteAt: firstAt,
    },
    ignoredReason: null,
    rawDistanceMeters: rawDistance,
    shouldPromptUser: false,
    shouldEscalate: false,
  };
}

export function acknowledgeDeviationSafe(
  state: DeviationMonitorState,
  timestamp = Date.now(),
  cooldownMs = DEFAULT_DEVIATION_CONFIG.cooldownAfterSafeMs
): DeviationMonitorState {
  return {
    ...state,
    status: 'acknowledged_safe',
    consecutiveOffRouteCount: 0,
    firstOffRouteAt: null,
    confirmationDeadline: null,
    resolvedAt: timestamp,
    cooldownUntil: timestamp + cooldownMs,
  };
}

export function escalateDeviationNow(
  state: DeviationMonitorState,
  timestamp = Date.now()
): DeviationMonitorState {
  return {
    ...state,
    status: 'escalated',
    confirmationDeadline: null,
    escalatedAt: state.escalatedAt ?? timestamp,
    eventId: state.eventId || `dev_${timestamp}`,
    escalationDispatched: true,
  };
}
