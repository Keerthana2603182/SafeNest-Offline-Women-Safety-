import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  get,
  onValue,
  ref,
  set,
  update,
} from 'firebase/database';
import { auth, database, ensureAuthenticatedUser } from './firebase';
import {
  createInitialDeviationState,
  DeviationMonitorState,
  evaluateDeviationSample,
  GpsSample,
  RoutePoint,
} from './route-deviation';
import {
  AlertDispatchType,
  buildEmergencyAlertMessage,
  buildManualSmsUri,
  buildTrackingUrl,
  filterSelectedContacts,
  generateCryptographicShareId,
  JourneyPublicInfo,
  PublicDeviationStatus,
  stripUndefined,
  TrailPoint,
  TrustedContact,
} from './safety-utils';

export {
  buildEmergencyAlertMessage,
  buildManualSmsUri,
  buildTrackingUrl,
  filterSelectedContacts,
  generateCryptographicShareId,
  stripUndefined,
};
export type {
  AlertDispatchType,
  JourneyPublicInfo,
  PublicDeviationStatus,
  TrailPoint,
  TrustedContact,
};

export type LiveShareSession = {
  id: string;
  userId: string;
  userName?: string;
  status: 'active' | 'revoked' | 'expired' | 'sos' | 'resolved';
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed?: number | null;
  heading?: number | null;
  altitude?: number | null;
  startedAt: number;
  updatedAt: number;
  expiresAt?: number;
  note?: string;
  isSOS?: boolean;
  journey?: JourneyPublicInfo;
  trail?: TrailPoint[];
  escalatedAt?: number;
  deviation?: PublicDeviationStatus;
};

export type SafetyTimerState = {
  isActive: boolean;
  initialSeconds: number;
  targetEndTime: number;
  activityNote: string;
  startedAt: number;
  status: 'running' | 'completed' | 'overdue' | 'cancelled';
  watchId?: string;
  shareId?: string;
};

export type JourneySession = {
  id: string;
  shareId: string;
  watchId?: string;
  journeyName: string;
  pickup: string;
  destination: string;
  pickupCoords?: RoutePoint;
  destinationCoords?: RoutePoint;
  plannedRoute?: RoutePoint[];
  routeDistanceMeters?: number;
  routeDurationSeconds?: number;
  routeProvider?: 'osrm' | 'direct_fallback';
  deviationConfirmationSeconds?: number;
  expectedDurationMinutes: number;
  etaTimestamp?: number;
  driverName?: string;
  driverPhone?: string;
  vehiclePlate?: string;
  vehicleModel?: string;
  rideReference?: string;
  notes?: string;
  selectedContactIds?: string[];
  consentGivenAt?: number;
  escalatedAt?: number;
  startedAt: number;
  arrivedSafely?: boolean;
  status: 'active' | 'completed' | 'cancelled';
};

export type DeviationEventRecord = {
  id: string;
  userId: string;
  shareId: string;
  journeyId?: string;
  status: 'awaiting_confirmation' | 'acknowledged_safe' | 'escalated';
  distanceMeters: number;
  latitude?: number;
  longitude?: number;
  accuracy?: number | null;
  detectedAt: number;
  resolvedAt?: number;
  escalatedAt?: number;
  dispatchId?: string;
};

export type RecipientDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'failed';

export type RecipientDeliveryState = {
  contactId: string;
  name: string;
  phone: string;
  status: RecipientDeliveryStatus;
  providerSid?: string | null;
  error?: string | null;
  updatedAt: number;
};

export type AlertDispatchRecord = {
  id: string;
  shareId: string;
  userId: string;
  type: AlertDispatchType;
  idempotencyKey: string;
  createdAt: number;
  messagePreview: string;
  providerMode: 'twilio' | 'unconfigured' | 'dry_run';
  overallStatus:
    | 'pending'
    | 'accepted'
    | 'partially_failed'
    | 'failed'
    | 'provider_unconfigured'
    | 'duplicate_prevented';
  recipients: Record<string, RecipientDeliveryState>;
};

export type SafetyWatchRecord = {
  id: string;
  userId: string;
  userName?: string;
  shareId: string;
  etaTimestamp: number;
  status: 'active' | 'arrived' | 'overdue' | 'cancelled';
  selectedContactIds: string[];
  journey?: JourneyPublicInfo;
  createdAt: number;
  arrivedAt?: number;
  escalatedAt?: number;
};

const ACTIVE_SHARE_KEY = 'safenest_active_share_id';
const ACTIVE_SHARES_MAP_KEY = 'safenest_active_shares_map';
const ACTIVE_SOS_KEY = 'safenest_active_sos_state';
const PENDING_SESSIONS_KEY = 'safenest_pending_sessions';
const PENDING_WATCHES_KEY = 'safenest_pending_watches';
const PENDING_JOURNEYS_KEY = 'safenest_pending_journeys';
const PENDING_DISPATCHES_KEY = 'safenest_pending_dispatches';
const PERSISTENT_TIMER_KEY = 'safenest_persistent_timer';
const ACTIVE_JOURNEY_KEY = 'safenest_active_journey';
const OFFLINE_QUEUE_KEY = 'safenest_offline_queue';
const ACTIVE_WATCH_KEY = 'safenest_active_watch';
const TRAIL_CACHE_KEY = 'safenest_live_trail_cache';
const DEVIATION_STATE_KEY = 'safenest_deviation_state';

export type ShareConsumer = 'sos' | 'journey' | 'safety_watch' | 'live_gps';

export type ActiveSosRecord = {
  shareId: string;
  startedAt: number;
  timestampLabel: string;
  cloudSynced: boolean;
  dispatchId?: string;
  journey?: JourneyPublicInfo;
};

const DEFAULT_FUNCTIONS_BASE_URL =
  process.env.EXPO_PUBLIC_FUNCTIONS_BASE_URL ||
  'https://us-central1-safenest-98008.cloudfunctions.net';

async function readActiveSharesMap(): Promise<Partial<Record<ShareConsumer, string>>> {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_SHARES_MAP_KEY);
    if (raw) {
      return JSON.parse(raw) as Partial<Record<ShareConsumer, string>>;
    }
  } catch {
    // Ignore storage read errors
  }
  return {};
}

async function writeActiveSharesMap(map: Partial<Record<ShareConsumer, string>>): Promise<void> {
  try {
    await AsyncStorage.setItem(ACTIVE_SHARES_MAP_KEY, JSON.stringify(map));
    const remainingIds = Object.values(map).filter((v): v is string => Boolean(v));
    if (remainingIds.length > 0) {
      await AsyncStorage.setItem(ACTIVE_SHARE_KEY, map.sos || remainingIds[0]);
    } else {
      await AsyncStorage.removeItem(ACTIVE_SHARE_KEY);
    }
  } catch {
    // Non-fatal
  }
}

export async function getActiveShareIds(): Promise<string[]> {
  const map = await readActiveSharesMap();
  const ids = new Set<string>();
  for (const val of Object.values(map)) {
    if (val) ids.add(val);
  }
  try {
    const fallback = await AsyncStorage.getItem(ACTIVE_SHARE_KEY);
    if (fallback) ids.add(fallback);
  } catch {
    // Ignore
  }
  return Array.from(ids);
}

export async function saveActiveSosRecord(record: ActiveSosRecord | null): Promise<void> {
  try {
    if (record) {
      await AsyncStorage.setItem(ACTIVE_SOS_KEY, JSON.stringify(record));
    } else {
      await AsyncStorage.removeItem(ACTIVE_SOS_KEY);
    }
  } catch {
    // Non-fatal
  }
}

export async function getActiveSosRecord(): Promise<ActiveSosRecord | null> {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_SOS_KEY);
    if (raw) {
      return JSON.parse(raw) as ActiveSosRecord;
    }
  } catch {
    // Ignore
  }
  return null;
}

export type QueuedLocationUpdate = {
  shareId: string;
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    speed?: number | null;
    heading?: number | null;
    altitude?: number | null;
  };
  timestamp: number;
};

/**
 * Enqueue pending location update when device is offline
 */
export async function enqueueOfflineLocation(
  shareId: string,
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    speed?: number | null;
    heading?: number | null;
    altitude?: number | null;
  }
): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    const queue: QueuedLocationUpdate[] = raw ? (JSON.parse(raw) as QueuedLocationUpdate[]) : [];
    // Keep last 30 updates maximum to avoid memory bloat
    queue.push({ shareId, coords, timestamp: Date.now() });
    if (queue.length > 30) {
      queue.shift();
    }
    await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // Quiet
  }
}

async function readPendingSessions(): Promise<Record<string, LiveShareSession>> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_SESSIONS_KEY);
    if (raw) {
      return JSON.parse(raw) as Record<string, LiveShareSession>;
    }
  } catch {
    // Ignore storage read errors
  }
  return {};
}

async function writePendingSessions(pending: Record<string, LiveShareSession>): Promise<void> {
  try {
    if (Object.keys(pending).length === 0) {
      await AsyncStorage.removeItem(PENDING_SESSIONS_KEY);
    } else {
      await AsyncStorage.setItem(PENDING_SESSIONS_KEY, JSON.stringify(pending));
    }
  } catch {
    // Non-fatal
  }
}

async function flushPendingSessions(): Promise<Set<string>> {
  const pending = await readPendingSessions();
  const stillPending = new Set<string>(Object.keys(pending));
  if (stillPending.size === 0) return stillPending;

  let uid: string;
  try {
    uid = await ensureAuthenticatedUser();
  } catch {
    return stillPending;
  }

  let changed = false;
  for (const [shareId, session] of Object.entries(pending)) {
    try {
      const payload = stripUndefined({
        ...session,
        userId: uid,
      });
      await set(ref(database, `live_locations/${shareId}`), payload);
      delete pending[shareId];
      stillPending.delete(shareId);
      changed = true;
    } catch {
      // Keep in pending if still offline or transient error
    }
  }

  if (changed) {
    await writePendingSessions(pending);
  }
  return stillPending;
}

/**
 * Sync and drain all pending offline sessions, watches, journeys, and location updates to Firebase
 */
export async function syncOfflineQueue(): Promise<number> {
  try {
    const stillPendingSessions = await flushPendingSessions();

    // Flush pending watches & journeys created offline
    try {
      const uid = auth.currentUser?.uid || (await ensureAuthenticatedUser().catch(() => null));
      if (uid) {
        const rawWatches = await AsyncStorage.getItem(PENDING_WATCHES_KEY);
        if (rawWatches) {
          const watches = JSON.parse(rawWatches) as Record<string, SafetyWatchRecord>;
          let watchChanged = false;
          for (const [wId, w] of Object.entries(watches)) {
            try {
              await set(ref(database, `users/${uid}/safety_watches/${wId}`), stripUndefined({ ...w, userId: uid }));
              delete watches[wId];
              watchChanged = true;
            } catch {
              break;
            }
          }
          if (watchChanged) {
            if (Object.keys(watches).length === 0) {
              await AsyncStorage.removeItem(PENDING_WATCHES_KEY);
            } else {
              await AsyncStorage.setItem(PENDING_WATCHES_KEY, JSON.stringify(watches));
            }
          }
        }

        const rawJourneys = await AsyncStorage.getItem(PENDING_JOURNEYS_KEY);
        if (rawJourneys) {
          const journeys = JSON.parse(rawJourneys) as Record<string, JourneySession>;
          let journeyChanged = false;
          for (const [jId, j] of Object.entries(journeys)) {
            try {
              await set(ref(database, `users/${uid}/journeys/${jId}`), stripUndefined(j));
              delete journeys[jId];
              journeyChanged = true;
            } catch {
              break;
            }
          }
          if (journeyChanged) {
            if (Object.keys(journeys).length === 0) {
              await AsyncStorage.removeItem(PENDING_JOURNEYS_KEY);
            } else {
              await AsyncStorage.setItem(PENDING_JOURNEYS_KEY, JSON.stringify(journeys));
            }
          }
        }

        const rawDispatches = await AsyncStorage.getItem(PENDING_DISPATCHES_KEY);
        if (rawDispatches) {
          const pendingDispatches = JSON.parse(rawDispatches) as {
            dispatchId: string;
            shareId: string;
            type: AlertDispatchType;
            idempotencyKey: string;
            selectedContactIds: string[];
            journey?: JourneyPublicInfo | null;
            initialRecord: AlertDispatchRecord;
          }[];
          const remainingDispatches: typeof pendingDispatches = [];
          const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';

          for (let i = 0; i < pendingDispatches.length; i += 1) {
            const item = pendingDispatches[i];
            if (stillPendingSessions.has(item.shareId)) {
              remainingDispatches.push(item);
              continue;
            }
            try {
              await set(ref(database, `users/${uid}/alert_dispatches/${item.dispatchId}`), item.initialRecord);
              const res = await fetch(`${DEFAULT_FUNCTIONS_BASE_URL}/requestEmergencyDispatch`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
                },
                body: JSON.stringify({
                  dispatchId: item.dispatchId,
                  shareId: item.shareId,
                  type: item.type,
                  idempotencyKey: item.idempotencyKey,
                  selectedContactIds: item.selectedContactIds,
                  journey: item.journey ?? null,
                }),
              });
              if (!res.ok && res.status !== 404) {
                remainingDispatches.push(item);
              }
            } catch {
              remainingDispatches.push(...pendingDispatches.slice(i));
              break;
            }
          }

          if (remainingDispatches.length === 0) {
            await AsyncStorage.removeItem(PENDING_DISPATCHES_KEY);
          } else {
            await AsyncStorage.setItem(PENDING_DISPATCHES_KEY, JSON.stringify(remainingDispatches));
          }
        }
      }
    } catch {
      // Non-fatal pending metadata flush
    }

    const raw = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return 0;
    const queue: QueuedLocationUpdate[] = JSON.parse(raw) as QueuedLocationUpdate[];
    if (queue.length === 0) return 0;

    let syncedCount = 0;
    const remaining: QueuedLocationUpdate[] = [];
    let aborted = false;

    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      if (stillPendingSessions.has(item.shareId)) {
        remaining.push(item);
        continue;
      }
      if (aborted) {
        remaining.push(item);
        continue;
      }
      try {
        const sessionRef = ref(database, `live_locations/${item.shareId}`);
        await update(
          sessionRef,
          stripUndefined({
            latitude: item.coords.latitude,
            longitude: item.coords.longitude,
            accuracy: item.coords.accuracy,
            speed: item.coords.speed ?? null,
            heading: item.coords.heading ?? null,
            altitude: item.coords.altitude ?? null,
            updatedAt: item.timestamp,
          })
        );
        syncedCount += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('permission_denied')) {
          // Session was revoked or invalid; drop stale update rather than blocking queue
          continue;
        }
        aborted = true;
        remaining.push(item);
      }
    }

    if (remaining.length === 0) {
      await AsyncStorage.removeItem(OFFLINE_QUEUE_KEY);
    } else if (remaining.length !== queue.length) {
      await AsyncStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
    }
    return syncedCount;
  } catch {
    return 0;
  }
}

/**
 * Monitor real-time online/offline status using Firebase .info/connected
 */
export function subscribeToConnectionStatus(
  callback: (isOnline: boolean) => void
): () => void {
  try {
    const connectedRef = ref(database, '.info/connected');
    const unsubscribe = onValue(connectedRef, (snapshot) => {
      const isOnline = Boolean(snapshot.val());
      if (isOnline) {
        void syncOfflineQueue();
      }
      callback(isOnline);
    });
    return unsubscribe;
  } catch {
    callback(true);
    return () => {};
  }
}

export type StartLiveSharingResult = {
  shareId: string;
  cloudSynced: boolean;
};

/**
 * Start a new live location sharing session in Firebase Realtime Database
 */
export async function startLiveSharing({
  initialCoords,
  note = 'Live location',
  durationMinutes = 60,
  isSOS = false,
  journey,
  consumer,
}: {
  initialCoords: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    speed?: number | null;
    heading?: number | null;
    altitude?: number | null;
  };
  note?: string;
  durationMinutes?: number;
  isSOS?: boolean;
  journey?: JourneyPublicInfo;
  consumer?: ShareConsumer;
}): Promise<StartLiveSharingResult> {
  const shareId = generateCryptographicShareId();
  const now = Date.now();
  const expiresAt = now + durationMinutes * 60 * 1000;
  const resolvedConsumer: ShareConsumer =
    consumer ?? (isSOS ? 'sos' : journey ? 'journey' : 'live_gps');

  let userId = '';
  try {
    userId = await ensureAuthenticatedUser();
  } catch {
    userId = auth.currentUser?.uid || '';
  }
  const user = auth.currentUser;

  const initialTrail: TrailPoint[] = [
    {
      latitude: initialCoords.latitude,
      longitude: initialCoords.longitude,
      accuracy: initialCoords.accuracy,
      timestamp: now,
    },
  ];

  const cleanJourney = journey ? stripUndefined(journey) : undefined;

  const sessionData: LiveShareSession = stripUndefined({
    id: shareId,
    userId,
    userName: user?.email ? user.email.split('@')[0] : 'SafeNest User',
    status: isSOS ? 'sos' : 'active',
    latitude: initialCoords.latitude,
    longitude: initialCoords.longitude,
    accuracy: initialCoords.accuracy,
    speed: initialCoords.speed ?? null,
    heading: initialCoords.heading ?? null,
    altitude: initialCoords.altitude ?? null,
    startedAt: now,
    updatedAt: now,
    expiresAt,
    note,
    isSOS,
    ...(cleanJourney ? { journey: cleanJourney } : {}),
    trail: initialTrail,
  });

  // Persist local share state immediately so concurrent tracking & UI never block
  const sharesMap = await readActiveSharesMap();
  sharesMap[resolvedConsumer] = shareId;
  await writeActiveSharesMap(sharesMap);
  await AsyncStorage.setItem(
    `${TRAIL_CACHE_KEY}_${shareId}`,
    JSON.stringify({ shareId, points: initialTrail })
  ).catch(() => {});

  let cloudSynced = false;
  if (userId) {
    try {
      const sessionRef = ref(database, `live_locations/${shareId}`);
      await set(sessionRef, sessionData);
      cloudSynced = true;
    } catch {
      cloudSynced = false;
    }
  }

  if (!cloudSynced) {
    const pending = await readPendingSessions();
    pending[shareId] = sessionData;
    await writePendingSessions(pending);
  }

  return { shareId, cloudSynced };
}

/**
 * Push real-time coordinate update to an active session and maintain capped movement trail.
 */
export async function updateLiveLocation(
  shareId: string,
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    speed?: number | null;
    heading?: number | null;
    altitude?: number | null;
  }
): Promise<void> {
  const now = Date.now();
  let updatedTrail: TrailPoint[] | undefined;

  try {
    const trailKey = `${TRAIL_CACHE_KEY}_${shareId}`;
    const rawTrail = (await AsyncStorage.getItem(trailKey)) || (await AsyncStorage.getItem(TRAIL_CACHE_KEY));
    let points: TrailPoint[] = [];
    if (rawTrail) {
      const parsed = JSON.parse(rawTrail) as { shareId: string; points: TrailPoint[] };
      if (parsed.shareId === shareId && Array.isArray(parsed.points)) {
        points = parsed.points;
      }
    }
    const last = points[points.length - 1];
    const shouldAppend =
      !last ||
      now - last.timestamp >= 10000 ||
      Math.abs(last.latitude - coords.latitude) > 0.00008 ||
      Math.abs(last.longitude - coords.longitude) > 0.00008;

    if (shouldAppend) {
      points.push({
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy,
        timestamp: now,
      });
      if (points.length > 25) {
        points = points.slice(points.length - 25);
      }
      await AsyncStorage.setItem(trailKey, JSON.stringify({ shareId, points }));
      updatedTrail = points;
    }
  } catch {
    // Non-fatal trail cache error
  }

  // If initial session creation is still pending (created offline), create it with latest coords first
  const pending = await readPendingSessions();
  if (pending[shareId]) {
    const mergedSession: LiveShareSession = stripUndefined({
      ...pending[shareId],
      latitude: coords.latitude,
      longitude: coords.longitude,
      accuracy: coords.accuracy,
      speed: coords.speed ?? null,
      heading: coords.heading ?? null,
      altitude: coords.altitude ?? null,
      updatedAt: now,
      ...(updatedTrail ? { trail: updatedTrail } : {}),
    });
    pending[shareId] = mergedSession;
    await writePendingSessions(pending);
    await flushPendingSessions();
  } else {
    const sessionRef = ref(database, `live_locations/${shareId}`);
    try {
      await update(
        sessionRef,
        stripUndefined({
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy: coords.accuracy,
          speed: coords.speed ?? null,
          heading: coords.heading ?? null,
          altitude: coords.altitude ?? null,
          updatedAt: now,
          ...(updatedTrail ? { trail: updatedTrail } : {}),
        })
      );
    } catch {
      // Offline resilience: enqueue for reconnection sync
      await enqueueOfflineLocation(shareId, coords);
    }
  }

  void processActiveJourneyDeviation(shareId, {
    latitude: coords.latitude,
    longitude: coords.longitude,
    accuracy: coords.accuracy,
    speed: coords.speed ?? null,
    timestamp: now,
  });
}

/**
 * Updates live_locations journey arrival status while keeping location sharing active.
 */
export async function updateLiveSharingJourneyArrival(
  shareId: string,
  arrivedSafely: boolean
): Promise<void> {
  try {
    const sessionRef = ref(database, `live_locations/${shareId}`);
    await update(sessionRef, {
      status: arrivedSafely ? 'resolved' : 'active',
      'journey/arrivedSafely': arrivedSafely,
      updatedAt: Date.now(),
    });
  } catch {
    // Handled gracefully
  }
}

/**
 * Stop and revoke an active live location sharing session
 * CRITICAL SECURITY: Immediately zeroes out sensitive GPS telemetry in Firebase
 * so revoked links cannot expose location data even if cached or interrogated.
 */
export async function stopLiveSharing(
  shareId: string,
  status: 'revoked' | 'resolved' | 'expired' = 'revoked'
): Promise<void> {
  try {
    const pending = await readPendingSessions();
    if (pending[shareId]) {
      delete pending[shareId];
      await writePendingSessions(pending);
    } else {
      const sessionRef = ref(database, `live_locations/${shareId}`);
      await update(sessionRef, {
        status,
        latitude: 0,
        longitude: 0,
        accuracy: null,
        speed: null,
        heading: null,
        altitude: null,
        trail: null,
        ...(status === 'revoked' ? { journey: null, deviation: null } : {}),
        updatedAt: Date.now(),
      });
    }
  } catch {
    // Offline resilience: clean up local reference regardless
  } finally {
    const sharesMap = await readActiveSharesMap();
    (Object.keys(sharesMap) as ShareConsumer[]).forEach((consumerKey) => {
      if (sharesMap[consumerKey] === shareId) {
        delete sharesMap[consumerKey];
      }
    });
    await writeActiveSharesMap(sharesMap);
    await AsyncStorage.removeItem(`${TRAIL_CACHE_KEY}_${shareId}`).catch(() => {});
    await AsyncStorage.removeItem(TRAIL_CACHE_KEY).catch(() => {});
    const activeJourney = await getActiveJourney();
    if (!activeJourney || activeJourney.shareId === shareId) {
      await AsyncStorage.removeItem(DEVIATION_STATE_KEY).catch(() => {});
    }
  }
}

/**
 * Get the currently active local share session ID (optionally scoped to a consumer)
 */
export async function getActiveShareId(consumer?: ShareConsumer): Promise<string | null> {
  try {
    if (consumer) {
      const map = await readActiveSharesMap();
      return map[consumer] || null;
    }
    return await AsyncStorage.getItem(ACTIVE_SHARE_KEY);
  } catch {
    return null;
  }
}

/**
 * Subscribe in real-time to a live location session (for emergency contacts)
 */
export function subscribeToLiveLocation(
  shareId: string,
  callback: (session: LiveShareSession | null) => void
): () => void {
  try {
    const sessionRef = ref(database, `live_locations/${shareId}`);
    const unsubscribe = onValue(
      sessionRef,
      (snapshot) => {
        if (snapshot.exists()) {
          callback(snapshot.val() as LiveShareSession);
        } else {
          callback(null);
        }
      },
      () => {
        callback(null);
      }
    );
    return unsubscribe;
  } catch {
    callback(null);
    return () => {};
  }
}

/**
 * Sync trusted contacts to Firebase Realtime Database for authenticated user
 * Returns true if synced to cloud, false if operating offline/local
 */
export async function syncContactsToCloud(
  userId: string,
  contacts: TrustedContact[]
): Promise<boolean> {
  try {
    const userContactsRef = ref(database, `users/${userId}/contacts`);
    await set(userContactsRef, contacts);
    return true;
  } catch {
    // Offline / security rules fallback handled gracefully
    return false;
  }
}

/**
 * Fetch trusted contacts from cloud for authenticated user
 */
export async function fetchContactsFromCloud(
  userId: string
): Promise<TrustedContact[] | null> {
  try {
    const userContactsRef = ref(database, `users/${userId}/contacts`);
    const snapshot = await get(userContactsRef);
    if (snapshot.exists()) {
      return snapshot.val() as TrustedContact[];
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Save persistent safety timer state across app restarts
 * Returns true if synced to cloud, false if local only
 */
export async function savePersistentTimer(
  timer: SafetyTimerState
): Promise<boolean> {
  const cleanTimer = stripUndefined(timer);
  try {
    await AsyncStorage.setItem(PERSISTENT_TIMER_KEY, JSON.stringify(cleanTimer));
    const uid = auth.currentUser?.uid || (await ensureAuthenticatedUser().catch(() => null));
    if (uid) {
      const userTimerRef = ref(database, `users/${uid}/safety_timer`);
      await set(userTimerRef, cleanTimer);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Retrieve persistent safety timer state
 */
export async function getPersistentTimer(): Promise<SafetyTimerState | null> {
  try {
    const stored = await AsyncStorage.getItem(PERSISTENT_TIMER_KEY);
    if (stored) {
      return JSON.parse(stored) as SafetyTimerState;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Clear persistent safety timer
 */
export async function clearPersistentTimer(): Promise<void> {
  try {
    await AsyncStorage.removeItem(PERSISTENT_TIMER_KEY);
    const user = auth.currentUser;
    if (user) {
      const userTimerRef = ref(database, `users/${user.uid}/safety_timer`);
      await update(userTimerRef, { status: 'completed', isActive: false });
    }
  } catch {
    // Handled
  }
}

/**
 * Save active Journey Mode session
 */
export async function saveActiveJourney(journey: JourneySession): Promise<boolean> {
  const cleanJourney = stripUndefined(journey);
  try {
    await AsyncStorage.setItem(ACTIVE_JOURNEY_KEY, JSON.stringify(cleanJourney));
    const uid = auth.currentUser?.uid || (await ensureAuthenticatedUser().catch(() => null));
    if (uid) {
      const journeyRef = ref(database, `users/${uid}/journeys/${cleanJourney.id}`);
      await set(journeyRef, cleanJourney);
      return true;
    }
  } catch {
    // Queue below for offline sync
  }
  try {
    const raw = await AsyncStorage.getItem(PENDING_JOURNEYS_KEY);
    const pending: Record<string, JourneySession> = raw ? (JSON.parse(raw) as Record<string, JourneySession>) : {};
    pending[cleanJourney.id] = cleanJourney;
    await AsyncStorage.setItem(PENDING_JOURNEYS_KEY, JSON.stringify(pending));
  } catch {
    // Handled
  }
  return false;
}

/**
 * Get currently active Journey Mode session if any
 */
export async function getActiveJourney(): Promise<JourneySession | null> {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_JOURNEY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as JourneySession;
      if (parsed.status === 'active') {
        return parsed;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Retrieves saved journey or Safe Arrival Watch metadata if currently active.
 * Returns null if no journey or watch is active so SOS never invents trip details.
 */
export async function getActiveJourneyDetailsForEmergency(): Promise<JourneyPublicInfo | null> {
  try {
    const activeJourney = await getActiveJourney();
    if (activeJourney && activeJourney.status === 'active') {
      return stripUndefined({
        journeyName: activeJourney.journeyName,
        pickup: activeJourney.pickup,
        destination: activeJourney.destination,
        ...(activeJourney.pickupCoords ? { pickupCoords: activeJourney.pickupCoords } : {}),
        ...(activeJourney.destinationCoords ? { destinationCoords: activeJourney.destinationCoords } : {}),
        ...(activeJourney.driverName ? { driverName: activeJourney.driverName } : {}),
        ...(activeJourney.driverPhone ? { driverPhone: activeJourney.driverPhone } : {}),
        ...(activeJourney.vehiclePlate ? { vehiclePlate: activeJourney.vehiclePlate } : {}),
        ...(activeJourney.vehicleModel ? { vehicleModel: activeJourney.vehicleModel } : {}),
        ...(activeJourney.rideReference ? { rideReference: activeJourney.rideReference } : {}),
        expectedDurationMinutes: activeJourney.expectedDurationMinutes,
        etaTimestamp:
          activeJourney.etaTimestamp ??
          activeJourney.startedAt + activeJourney.expectedDurationMinutes * 60 * 1000,
        ...(typeof activeJourney.arrivedSafely === 'boolean'
          ? { arrivedSafely: activeJourney.arrivedSafely }
          : {}),
        ...(activeJourney.notes ? { notes: activeJourney.notes } : {}),
      });
    }

    const activeWatch = await getActiveSafetyWatch();
    if (activeWatch?.journey) {
      return stripUndefined(activeWatch.journey);
    }
    if (activeWatch) {
      const timer = await getPersistentTimer();
      if (timer?.activityNote?.trim()) {
        return stripUndefined({
          journeyName: 'Safe Arrival Watch',
          pickup: 'Current Location',
          destination: timer.activityNote.trim(),
          expectedDurationMinutes: Math.max(1, Math.round(timer.initialSeconds / 60)),
          etaTimestamp: activeWatch.etaTimestamp,
        });
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Mark safe arrival in active journey (keeps live location streaming active until manually stopped)
 */
export async function markJourneyArrival(journeyId: string): Promise<void> {
  try {
    const current = await getActiveJourney();
    if (current && current.id === journeyId) {
      const updated: JourneySession = { ...current, arrivedSafely: true };
      await AsyncStorage.setItem(ACTIVE_JOURNEY_KEY, JSON.stringify(updated));
      const user = auth.currentUser;
      if (user) {
        const journeyRef = ref(database, `users/${user.uid}/journeys/${journeyId}`);
        await update(journeyRef, { arrivedSafely: true });
      }
    }
  } catch {
    // Handled
  }
}

/**
 * End journey and stop live location sharing
 */
export async function endJourney(journeyId: string): Promise<void> {
  try {
    const current = await getActiveJourney();
    if (current) {
      if (current.shareId) {
        await stopLiveSharing(current.shareId, 'revoked');
      }
      const finished: JourneySession = { ...current, status: 'completed' };
      await AsyncStorage.setItem(ACTIVE_JOURNEY_KEY, JSON.stringify(finished));
      const user = auth.currentUser;
      if (user) {
        const journeyRef = ref(database, `users/${user.uid}/journeys/${journeyId}`);
        await update(journeyRef, { status: 'completed' });
      }
    }
  } catch {
    // Handled
  } finally {
    await AsyncStorage.removeItem(ACTIVE_JOURNEY_KEY);
  }
}

/**
 * Dispatches automated notifications via Firebase Cloud Functions (`requestEmergencyDispatch`)
 * with honest per-recipient delivery tracking. Never fabricates 'sent' or 'delivered' states
 * when the backend or SMS provider is unavailable or unconfigured.
 */
export async function dispatchEmergencyAlert({
  shareId,
  type,
  idempotencyKey,
  contacts,
  coords,
  journey,
}: {
  shareId: string;
  type: AlertDispatchType;
  idempotencyKey: string;
  contacts: TrustedContact[];
  coords?: { latitude: number; longitude: number } | null;
  journey?: JourneyPublicInfo | null;
}): Promise<AlertDispatchRecord> {
  let uid = '';
  try {
    uid = await ensureAuthenticatedUser();
  } catch {
    uid = auth.currentUser?.uid || '';
  }
  const user = auth.currentUser;
  const now = Date.now();
  const dispatchId = `dp_${type}_${now}_${Math.random().toString(36).slice(2, 7)}`;
  const eligible = filterSelectedContacts(contacts);
  const trackingUrl = shareId ? buildTrackingUrl(shareId) : '';
  const cleanJourney = journey ? stripUndefined(journey) : null;

  const messagePreview = buildEmergencyAlertMessage({
    type,
    userName: user?.email ? user.email.split('@')[0] : 'SafeNest User',
    trackingUrl,
    coords,
    timestamp: now,
    journey: cleanJourney,
  });

  const recipients: Record<string, RecipientDeliveryState> = {};
  for (const c of eligible) {
    recipients[c.id] = {
      contactId: c.id,
      name: c.name,
      phone: c.phone,
      status: 'pending',
      updatedAt: now,
    };
  }

  const initialRecord: AlertDispatchRecord = stripUndefined({
    id: dispatchId,
    shareId,
    userId: uid,
    type,
    idempotencyKey,
    createdAt: now,
    messagePreview,
    providerMode: 'unconfigured',
    overallStatus: eligible.length === 0 ? 'failed' : 'pending',
    recipients,
  });

  if (eligible.length === 0) {
    return initialRecord;
  }

  const dispatchRef = uid ? ref(database, `users/${uid}/alert_dispatches/${dispatchId}`) : null;
  if (dispatchRef) {
    try {
      await set(dispatchRef, initialRecord);
    } catch {
      // Continue even if offline; backend call below will report honest failure
    }
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutHandle = controller ? setTimeout(() => controller.abort(), 10000) : null;

  try {
    const idToken = user ? await user.getIdToken() : '';
    const res = await fetch(`${DEFAULT_FUNCTIONS_BASE_URL}/requestEmergencyDispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify({
        dispatchId,
        shareId,
        type,
        idempotencyKey,
        selectedContactIds: eligible.map((c) => c.id),
        journey: cleanJourney,
      }),
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (res.ok) {
      const serverResult = (await res.json()) as Partial<AlertDispatchRecord> & { duplicate?: boolean };
      const finalRecord: AlertDispatchRecord = {
        ...initialRecord,
        overallStatus: serverResult.overallStatus ?? initialRecord.overallStatus,
        providerMode: serverResult.providerMode ?? initialRecord.providerMode,
        recipients: serverResult.recipients ?? initialRecord.recipients,
      };
      return finalRecord;
    }

    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    const reason =
      res.status === 404
        ? 'Cloud Functions not deployed (requires Firebase Blaze plan). Use Manual SMS Fallback.'
        : errJson.error || `Backend HTTP ${res.status}. Use Manual SMS Fallback.`;

    const failedRecipients: Record<string, RecipientDeliveryState> = {};
    for (const c of eligible) {
      failedRecipients[c.id] = {
        ...recipients[c.id],
        status: 'failed',
        error: reason,
        updatedAt: Date.now(),
      };
    }

    const failedRecord: AlertDispatchRecord = {
      ...initialRecord,
      overallStatus: res.status === 404 ? 'provider_unconfigured' : 'failed',
      recipients: failedRecipients,
    };
    if (dispatchRef) {
      await update(dispatchRef, {
        overallStatus: failedRecord.overallStatus,
        recipients: failedRecipients,
      }).catch(() => {});
    }
    return failedRecord;
  } catch {
    const reason =
      'Automated SMS backend unreachable (offline, timed out, or Cloud Functions not deployed). Use Manual SMS Fallback.';
    const failedRecipients: Record<string, RecipientDeliveryState> = {};
    for (const c of eligible) {
      failedRecipients[c.id] = {
        ...recipients[c.id],
        status: 'failed',
        error: reason,
        updatedAt: Date.now(),
      };
    }

    const failedRecord: AlertDispatchRecord = {
      ...initialRecord,
      overallStatus: 'failed',
      recipients: failedRecipients,
    };
    if (dispatchRef) {
      await update(dispatchRef, {
        overallStatus: 'failed',
        recipients: failedRecipients,
      }).catch(() => {});
    }
    try {
      const rawPending = await AsyncStorage.getItem(PENDING_DISPATCHES_KEY);
      const pendingList = rawPending ? (JSON.parse(rawPending) as unknown[]) : [];
      pendingList.push({
        dispatchId,
        shareId,
        type,
        idempotencyKey,
        selectedContactIds: eligible.map((c) => c.id),
        journey: cleanJourney,
        initialRecord,
      });
      await AsyncStorage.setItem(PENDING_DISPATCHES_KEY, JSON.stringify(pendingList));
    } catch {
      // Non-fatal offline queue save
    }
    return failedRecord;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * Subscribes to real-time delivery status updates for an alert dispatch record.
 */
export function subscribeToAlertDispatch(
  dispatchId: string,
  callback: (record: AlertDispatchRecord | null) => void
): () => void {
  const user = auth.currentUser;
  if (!user || !dispatchId) {
    return () => {};
  }

  try {
    const dispatchRef = ref(database, `users/${user.uid}/alert_dispatches/${dispatchId}`);
    return onValue(
      dispatchRef,
      (snapshot) => {
        callback(snapshot.exists() ? (snapshot.val() as AlertDispatchRecord) : null);
      },
      () => callback(null)
    );
  } catch {
    return () => {};
  }
}

/**
 * Registers an active Safe Arrival Watch synced to RTDB so Cloud Functions can escalate
 * if the user fails to check in even when the app is closed.
 */
export async function registerSafetyWatch({
  watchId,
  shareId,
  etaTimestamp,
  selectedContactIds,
  journey,
}: {
  watchId?: string;
  shareId: string;
  etaTimestamp: number;
  selectedContactIds: string[];
  journey?: JourneyPublicInfo;
}): Promise<SafetyWatchRecord> {
  let uid = '';
  try {
    uid = await ensureAuthenticatedUser();
  } catch {
    uid = auth.currentUser?.uid || '';
  }
  const user = auth.currentUser;
  const now = Date.now();
  const id = watchId || `watch_${now}`;
  const cleanJourney = journey ? stripUndefined(journey) : undefined;

  const watch: SafetyWatchRecord = stripUndefined({
    id,
    userId: uid,
    userName: user?.email ? user.email.split('@')[0] : 'SafeNest User',
    shareId,
    etaTimestamp,
    status: 'active',
    selectedContactIds,
    ...(cleanJourney ? { journey: cleanJourney } : {}),
    createdAt: now,
  });

  await AsyncStorage.setItem(ACTIVE_WATCH_KEY, JSON.stringify(watch));
  let synced = false;
  if (uid) {
    try {
      await set(ref(database, `users/${uid}/safety_watches/${id}`), watch);
      synced = true;
    } catch {
      synced = false;
    }
  }
  if (!synced) {
    try {
      const raw = await AsyncStorage.getItem(PENDING_WATCHES_KEY);
      const pending: Record<string, SafetyWatchRecord> = raw
        ? (JSON.parse(raw) as Record<string, SafetyWatchRecord>)
        : {};
      pending[id] = watch;
      await AsyncStorage.setItem(PENDING_WATCHES_KEY, JSON.stringify(pending));
    } catch {
      // Quiet offline fallback
    }
  }
  return watch;
}

export async function getActiveSafetyWatch(): Promise<SafetyWatchRecord | null> {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_WATCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SafetyWatchRecord;
    if (parsed.status === 'active' || parsed.status === 'overdue') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function markSafetyWatchArrived(watchId: string): Promise<void> {
  try {
    const now = Date.now();
    const current = await getActiveSafetyWatch();
    if (current && current.id === watchId) {
      const updated: SafetyWatchRecord = { ...current, status: 'arrived', arrivedAt: now };
      await AsyncStorage.setItem(ACTIVE_WATCH_KEY, JSON.stringify(updated));
    }
    const user = auth.currentUser;
    if (user) {
      await update(ref(database, `users/${user.uid}/safety_watches/${watchId}`), {
        status: 'arrived',
        arrivedAt: now,
      });
    }
  } catch {
    // Handled
  }
}

export async function markSafetyWatchOverdueLocal(watchId: string): Promise<void> {
  try {
    const now = Date.now();
    const current = await getActiveSafetyWatch();
    if (current && current.id === watchId && current.status === 'active') {
      const updated: SafetyWatchRecord = { ...current, status: 'overdue', escalatedAt: now };
      await AsyncStorage.setItem(ACTIVE_WATCH_KEY, JSON.stringify(updated));
    }
    const uid = auth.currentUser?.uid || (await ensureAuthenticatedUser().catch(() => null));
    if (uid) {
      await update(ref(database, `users/${uid}/safety_watches/${watchId}`), {
        status: 'overdue',
        escalatedAt: now,
      });
    }
  } catch {
    // Handled
  }
}

export async function promoteLiveSessionToOverdueSos(
  shareId: string,
  escalatedAt = Date.now()
): Promise<void> {
  if (!shareId) return;
  try {
    const sessionRef = ref(database, `live_locations/${shareId}`);
    const snap = await get(sessionRef);
    if (!snap.exists()) return;
    const val = snap.val() as LiveShareSession | null;
    if (!val || val.status === 'revoked' || val.status === 'resolved') {
      return;
    }
    await update(sessionRef, {
      status: 'sos',
      isSOS: true,
      escalatedAt,
      updatedAt: escalatedAt,
    });
  } catch {
    // Handled gracefully when offline
  }
}

/**
 * Checks if an active Safe Arrival Watch has passed its ETA (e.g., while backgrounded)
 * and transitions it atomically to overdue + promotes its share stream to SOS.
 */
export async function checkAndEscalateOverdueWatches(
  coords?: { latitude: number; longitude: number } | null
): Promise<SafetyWatchRecord | null> {
  try {
    const watch = await getActiveSafetyWatch();
    if (!watch || watch.status !== 'active' || Date.now() < watch.etaTimestamp) {
      return null;
    }

    const now = Date.now();
    await markSafetyWatchOverdueLocal(watch.id);

    const timer = await getPersistentTimer();
    if (timer && (timer.watchId === watch.id || timer.isActive)) {
      await savePersistentTimer({
        ...timer,
        isActive: false,
        status: 'overdue',
      });
    }

    if (watch.shareId) {
      await promoteLiveSessionToOverdueSos(watch.shareId, now);
      const uid = auth.currentUser?.uid || (await ensureAuthenticatedUser().catch(() => null));
      if (uid && Array.isArray(watch.selectedContactIds) && watch.selectedContactIds.length > 0) {
        const cloudContacts = await fetchContactsFromCloud(uid);
        const chosen = filterSelectedContacts(cloudContacts || [], watch.selectedContactIds);
        if (chosen.length > 0) {
          await dispatchEmergencyAlert({
            shareId: watch.shareId,
            type: 'overdue',
            idempotencyKey: `overdue_${watch.id}`,
            contacts: chosen,
            coords: coords ?? null,
            journey: watch.journey ?? null,
          });
        }
      }
    }

    return { ...watch, status: 'overdue', escalatedAt: now };
  } catch {
    return null;
  }
}

export async function cancelSafetyWatch(watchId: string): Promise<void> {
  try {
    const user = auth.currentUser;
    if (user) {
      await update(ref(database, `users/${user.uid}/safety_watches/${watchId}`), {
        status: 'cancelled',
      });
    }
  } catch {
    // Handled
  } finally {
    await AsyncStorage.removeItem(ACTIVE_WATCH_KEY);
  }
}

const deviationListeners = new Set<(state: DeviationMonitorState) => void>();

export function subscribeToDeviationState(
  listener: (state: DeviationMonitorState) => void
): () => void {
  deviationListeners.add(listener);
  return () => {
    deviationListeners.delete(listener);
  };
}

function emitDeviationState(state: DeviationMonitorState): void {
  deviationListeners.forEach((cb) => {
    try {
      cb(state);
    } catch {
      // Listener guard
    }
  });
}

export async function getDeviationMonitorState(): Promise<DeviationMonitorState> {
  try {
    const raw = await AsyncStorage.getItem(DEVIATION_STATE_KEY);
    if (raw) {
      return JSON.parse(raw) as DeviationMonitorState;
    }
  } catch {
    // Fall back to fresh initial state
  }
  return createInitialDeviationState();
}

export async function saveDeviationMonitorState(state: DeviationMonitorState): Promise<void> {
  try {
    await AsyncStorage.setItem(DEVIATION_STATE_KEY, JSON.stringify(state));
  } catch {
    // Quiet storage guard
  }
  emitDeviationState(state);
}

export async function clearDeviationMonitorState(): Promise<void> {
  try {
    await AsyncStorage.removeItem(DEVIATION_STATE_KEY);
  } catch {
    // Quiet cleanup
  }
  emitDeviationState(createInitialDeviationState());
}

export async function updateLiveDeviationStatus(
  shareId: string,
  deviation: PublicDeviationStatus | null
): Promise<void> {
  try {
    await update(
      ref(database, `live_locations/${shareId}`),
      stripUndefined({
        deviation,
        updatedAt: Date.now(),
      })
    );
  } catch {
    // Handled gracefully when offline
  }
}

export async function recordRouteDeviationEvent(
  event: Omit<DeviationEventRecord, 'userId'>
): Promise<DeviationEventRecord | null> {
  try {
    const uid = await ensureAuthenticatedUser();
    const record: DeviationEventRecord = stripUndefined({
      ...event,
      userId: uid,
    });
    await set(ref(database, `users/${uid}/route_deviations/${event.id}`), record);
    return record;
  } catch {
    return null;
  }
}

export async function updateActiveJourneyRoute(
  journeyId: string,
  route: {
    pickupCoords: RoutePoint;
    destinationCoords: RoutePoint;
    plannedRoute: RoutePoint[];
    routeDistanceMeters: number;
    routeDurationSeconds: number;
    routeProvider: 'osrm' | 'direct_fallback';
  }
): Promise<void> {
  try {
    const cleanRoute = stripUndefined(route);
    const current = await getActiveJourney();
    if (!current || current.id !== journeyId) return;
    const updated: JourneySession = { ...current, ...cleanRoute };
    await AsyncStorage.setItem(ACTIVE_JOURNEY_KEY, JSON.stringify(updated));
    const user = auth.currentUser;
    if (user) {
      await update(ref(database, `users/${user.uid}/journeys/${journeyId}`), cleanRoute);
    }
    if (current.shareId) {
      await update(
        ref(database, `live_locations/${current.shareId}/journey`),
        stripUndefined({
          pickupCoords: cleanRoute.pickupCoords,
          destinationCoords: cleanRoute.destinationCoords,
          plannedRoute: cleanRoute.plannedRoute,
          routeDistanceMeters: cleanRoute.routeDistanceMeters,
          routeDurationSeconds: cleanRoute.routeDurationSeconds,
          routeProvider: cleanRoute.routeProvider,
        })
      );
    }
    await clearDeviationMonitorState();
  } catch {
    // Handled gracefully
  }
}

async function processActiveJourneyDeviation(shareId: string, sample: GpsSample): Promise<void> {
  try {
    const journey = await getActiveJourney();
    if (
      !journey ||
      journey.shareId !== shareId ||
      journey.arrivedSafely ||
      !journey.plannedRoute ||
      journey.plannedRoute.length < 2
    ) {
      return;
    }

    const prevState = await getDeviationMonitorState();
    const evalResult = evaluateDeviationSample(prevState, sample, journey.plannedRoute, {
      confirmationWindowSeconds: journey.deviationConfirmationSeconds ?? 45,
    });

    if (evalResult.ignoredReason && evalResult.state === prevState) {
      return;
    }

    await saveDeviationMonitorState(evalResult.state);

    const statusPayload: PublicDeviationStatus = {
      status: evalResult.state.status,
      distanceMeters: evalResult.state.distanceMeters,
      detectedAt: evalResult.state.detectedAt,
      confirmationDeadline: evalResult.state.confirmationDeadline,
      resolvedAt: evalResult.state.resolvedAt,
      escalatedAt: evalResult.state.escalatedAt,
      eventId: evalResult.state.eventId,
    };

    const statusChanged = prevState.status !== evalResult.state.status;
    if (statusChanged || evalResult.state.status !== 'on_route') {
      await updateLiveDeviationStatus(shareId, statusPayload);
    }

    if (evalResult.shouldPromptUser && evalResult.state.eventId) {
      await recordRouteDeviationEvent({
        id: evalResult.state.eventId,
        shareId,
        journeyId: journey.id,
        status: 'awaiting_confirmation',
        distanceMeters: evalResult.state.distanceMeters,
        latitude: sample.latitude,
        longitude: sample.longitude,
        accuracy: sample.accuracy,
        detectedAt: evalResult.state.detectedAt ?? sample.timestamp,
      });
    }

    if (evalResult.shouldEscalate && evalResult.state.eventId) {
      let dispatchId: string | undefined;
      try {
        const uid = auth.currentUser?.uid || (await ensureAuthenticatedUser());
        const cloudContacts = await fetchContactsFromCloud(uid);
        const chosen = filterSelectedContacts(cloudContacts || [], journey.selectedContactIds);
        if (chosen.length > 0) {
          const dispatch = await dispatchEmergencyAlert({
            shareId,
            type: 'deviation',
            idempotencyKey: `deviation:${shareId}:${evalResult.state.eventId}`,
            contacts: chosen,
            coords: { latitude: sample.latitude, longitude: sample.longitude },
            journey: {
              journeyName: journey.journeyName,
              pickup: journey.pickup,
              destination: journey.destination,
              driverName: journey.driverName,
              driverPhone: journey.driverPhone,
              vehiclePlate: journey.vehiclePlate,
              vehicleModel: journey.vehicleModel,
              rideReference: journey.rideReference,
              expectedDurationMinutes: journey.expectedDurationMinutes,
              etaTimestamp: journey.etaTimestamp ?? journey.startedAt + journey.expectedDurationMinutes * 60 * 1000,
              notes: journey.notes,
              deviationMeters: evalResult.state.distanceMeters,
            },
          });
          dispatchId = dispatch.id;
        }
      } catch {
        // Non-fatal alert dispatch attempt
      }

      try {
        await update(ref(database, `live_locations/${shareId}`), {
          status: 'sos',
          isSOS: true,
          escalatedAt: evalResult.state.escalatedAt ?? sample.timestamp,
        });
      } catch {
        // Non-fatal live location promotion
      }

      await recordRouteDeviationEvent({
        id: evalResult.state.eventId,
        shareId,
        journeyId: journey.id,
        status: 'escalated',
        distanceMeters: evalResult.state.distanceMeters,
        latitude: sample.latitude,
        longitude: sample.longitude,
        accuracy: sample.accuracy,
        detectedAt: evalResult.state.detectedAt ?? sample.timestamp,
        escalatedAt: evalResult.state.escalatedAt ?? sample.timestamp,
        ...(dispatchId ? { dispatchId } : {}),
      });
    }
  } catch {
    // Non-fatal background deviation monitor guard
  }
}
