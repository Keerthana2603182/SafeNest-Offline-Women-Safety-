import type { DeviationStatus, RoutePoint } from './route-deviation';

export type TrailPoint = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  timestamp: number;
};

export type PublicDeviationStatus = {
  status: DeviationStatus;
  distanceMeters: number;
  detectedAt?: number | null;
  confirmationDeadline?: number | null;
  resolvedAt?: number | null;
  escalatedAt?: number | null;
  eventId?: string | null;
};

export type JourneyPublicInfo = {
  journeyName: string;
  pickup: string;
  destination: string;
  pickupCoords?: RoutePoint;
  destinationCoords?: RoutePoint;
  plannedRoute?: RoutePoint[];
  routeDistanceMeters?: number;
  routeDurationSeconds?: number;
  routeProvider?: 'osrm' | 'direct_fallback';
  driverName?: string;
  driverPhone?: string;
  vehiclePlate?: string;
  vehicleModel?: string;
  rideReference?: string;
  expectedDurationMinutes: number;
  etaTimestamp: number;
  arrivedSafely?: boolean;
  notes?: string;
  deviationMeters?: number;
};

export type TrustedContact = {
  id: string;
  name: string;
  phone: string;
  selectedForSOS?: boolean;
  consentConfirmed?: boolean;
};

export type AlertDispatchType = 'sos' | 'journey' | 'overdue' | 'arrival' | 'cancelled' | 'deviation';

/**
 * Recursively removes `undefined` keys from plain objects so Firebase RTDB
 * `set()` and `update()` never throw `value argument contains undefined`.
 * Explicit `null` values are preserved because RTDB uses `null` to delete fields.
 */
export function stripUndefined<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (val !== undefined) {
      out[key] = stripUndefined(val);
    }
  }
  return out as T;
}

export function buildTrackingUrl(shareId: string): string {
  return `https://safenest-98008.firebaseapp.com/track?id=${encodeURIComponent(shareId)}`;
}

export function filterSelectedContacts(
  contacts: TrustedContact[],
  selectedContactIds?: string[]
): TrustedContact[] {
  const hasExplicit = Array.isArray(selectedContactIds) && selectedContactIds.length > 0;
  const idSet = hasExplicit ? new Set(selectedContactIds) : null;
  const seenPhones = new Set<string>();
  const out: TrustedContact[] = [];

  for (const contact of contacts) {
    if (!contact || !contact.phone) continue;
    if (idSet) {
      if (!idSet.has(contact.id)) continue;
    } else if (contact.selectedForSOS === false) {
      continue;
    }
    const normalized = contact.phone.trim().replace(/[\s()-]/g, '');
    if (normalized.length < 5 || seenPhones.has(normalized)) continue;
    seenPhones.add(normalized);
    out.push(contact);
  }
  return out;
}

export function buildManualSmsUri(contacts: TrustedContact[], message: string): string {
  const phones = contacts
    .map((c) => c.phone.trim())
    .filter((p) => p.length >= 5);
  const recipientPart = phones.length > 0 ? phones.join(',') : '';
  return `sms:${recipientPart}?body=${encodeURIComponent(message)}`;
}

/**
 * Generate a cryptographically secure, high-entropy share ID
 * Uses Web Crypto API (16 bytes = 128 bits of entropy) with a collision-resistant timestamp prefix.
 */
export function generateCryptographicShareId(): string {
  try {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const buffer = new Uint8Array(16);
      globalThis.crypto.getRandomValues(buffer);
      const hex = Array.from(buffer, (b) => b.toString(16).padStart(2, '0')).join('');
      return `sn_${Date.now().toString(36)}_${hex}`;
    }
  } catch {
    // Fallback if getRandomValues is not available
  }

  const part1 = Math.random().toString(36).substring(2, 12).padEnd(8, '0');
  const part2 = Math.random().toString(36).substring(2, 12).padEnd(8, '0');
  return `sn_${Date.now().toString(36)}_${part1}${part2}`;
}

export function buildEmergencyAlertMessage({
  type,
  userName = 'SafeNest User',
  trackingUrl,
  coords,
  timestamp,
  journey,
}: {
  type: AlertDispatchType;
  userName?: string;
  trackingUrl?: string;
  coords?: { latitude: number; longitude: number } | null;
  timestamp?: number;
  journey?: JourneyPublicInfo | null;
}): string {
  const timeText = new Date(timestamp ?? Date.now()).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const locText = coords
    ? `Location: ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)} (https://maps.google.com/?q=${coords.latitude},${coords.longitude})`
    : 'Location: GPS fix pending';

  if (type === 'journey' && journey) {
    const parts = [
      `SafeNest Journey Alert (${userName}):`,
      `Trip: ${journey.journeyName} from ${journey.pickup} to ${journey.destination}.`,
    ];
    if (journey.vehiclePlate || journey.vehicleModel) {
      parts.push(`Vehicle: ${[journey.vehiclePlate, journey.vehicleModel].filter(Boolean).join(' - ')}.`);
    }
    if (journey.driverName || journey.driverPhone) {
      parts.push(`Driver: ${[journey.driverName, journey.driverPhone].filter(Boolean).join(' / ')}.`);
    }
    if (journey.rideReference) {
      parts.push(`Booking Ref: ${journey.rideReference}.`);
    }
    if (journey.expectedDurationMinutes) {
      parts.push(`Duration: ${journey.expectedDurationMinutes} min.`);
    }
    parts.push(
      `ETA: ${new Date(journey.etaTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
    );
    if (journey.notes) {
      parts.push(`Notes: ${journey.notes}.`);
    }
    parts.push(locText);
    if (trackingUrl) parts.push(`Live Track: ${trackingUrl}`);
    return parts.join(' ');
  }

  if (type === 'deviation') {
    const distText =
      journey?.deviationMeters && journey.deviationMeters > 0
        ? `${Math.round(journey.deviationMeters)}m off planned route`
        : 'significant route deviation';
    const tripSummary = journey
      ? `Route: ${journey.pickup} -> ${journey.destination}. Vehicle: ${journey.vehiclePlate || 'N/A'}. Driver: ${journey.driverName || 'N/A'} ${journey.driverPhone || ''}.`
      : '';
    return `URGENT SafeNest Route Deviation (${userName}) at ${timeText}: User is ${distText} and did not confirm safety. ${tripSummary} ${locText}. Live Track: ${trackingUrl || ''}`.trim();
  }

  if (type === 'overdue') {
    const tripSummary = journey
      ? `Destination: ${journey.destination}. Vehicle: ${journey.vehiclePlate || 'N/A'}. Driver: ${journey.driverName || 'N/A'} ${journey.driverPhone || ''}.`
      : '';
    return `URGENT SafeNest Overdue Watch: ${userName} missed safe arrival check-in (${timeText}). ${tripSummary} ${locText}. Live Track: ${trackingUrl || ''}`.trim();
  }

  if (type === 'arrival') {
    const dest = journey?.destination ? ` at ${journey.destination}` : '';
    return `SafeNest Update: ${userName} confirmed safe arrival${dest} at ${timeText}.`;
  }

  if (type === 'cancelled') {
    return `SafeNest Update: ${userName} cancelled the emergency alert at ${timeText} and revoked the live tracking link.`;
  }

  if (type === 'sos' && journey) {
    const tripParts: string[] = [];
    if (journey.destination) {
      tripParts.push(
        journey.pickup
          ? `Trip: ${journey.journeyName || 'Journey'} (${journey.pickup} -> ${journey.destination}).`
          : `Destination: ${journey.destination}.`
      );
    }
    if (journey.vehiclePlate || journey.vehicleModel) {
      tripParts.push(`Vehicle: ${[journey.vehiclePlate, journey.vehicleModel].filter(Boolean).join(' - ')}.`);
    }
    if (journey.driverName || journey.driverPhone) {
      tripParts.push(`Driver: ${[journey.driverName, journey.driverPhone].filter(Boolean).join(' / ')}.`);
    }
    if (journey.rideReference) {
      tripParts.push(`Ride Ref: ${journey.rideReference}.`);
    }
    const tripDetail = tripParts.length > 0 ? ` ${tripParts.join(' ')}` : '';
    return `EMERGENCY SafeNest SOS (${userName}) — Last GPS update: ${timeText}! I need help. ${locText}.${tripDetail} Live Track: ${trackingUrl || ''}`.trim();
  }

  return `EMERGENCY SafeNest SOS (${userName}) — Last GPS update: ${timeText}! I need help. ${locText}. Live Track: ${trackingUrl || ''}`.trim();
}
