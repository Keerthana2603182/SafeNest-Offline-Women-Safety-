import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Alert, AppState, Linking, PermissionsAndroid, Platform } from 'react-native';

import {
  checkAndEscalateOverdueWatches,
  getActiveShareIds,
  updateLiveLocation,
} from './safety-service';

export const BACKGROUND_LOCATION_TASK = 'safenest-background-location-task';
const TRACKING_CONSUMERS_KEY = 'safenest_tracking_consumers';

export type TrackingConsumer = 'sos' | 'live_gps' | 'journey' | 'safety_watch';

export type TrackedCoordinates = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  altitude?: number | null;
  speed?: number | null;
  heading?: number | null;
  timestamp?: number;
};

export type LocationPermissionResult = {
  granted: boolean;
  preciseGranted: boolean;
  canAskAgain: boolean;
  servicesEnabled: boolean;
  gpsAvailable: boolean;
};

export type StartTrackingResult = {
  started: boolean;
  backgroundActive: boolean;
  coords: TrackedCoordinates | null;
  limitationMessage: string | null;
};

type BackgroundTaskPayload = {
  locations?: Location.LocationObject[];
};

type LocationListener = (coords: TrackedCoordinates) => void;

const listeners = new Set<LocationListener>();
const activeConsumers = new Set<TrackingConsumer>();
let foregroundSubscription: Location.LocationSubscription | null = null;
let latestTrackedCoords: TrackedCoordinates | null = null;
let backgroundPermissionPromptedInSession = false;
let pendingForegroundServiceAppStateSub: { remove: () => void } | null = null;

function notifyListeners(coords: TrackedCoordinates) {
  latestTrackedCoords = coords;
  listeners.forEach((cb) => {
    try {
      cb(coords);
    } catch {
      // Isolate listener errors
    }
  });
}

function toTrackedCoordinates(loc: Location.LocationObject): TrackedCoordinates {
  return {
    latitude: loc.coords.latitude,
    longitude: loc.coords.longitude,
    accuracy: loc.coords.accuracy ?? null,
    altitude: loc.coords.altitude ?? null,
    speed: loc.coords.speed ?? null,
    heading: loc.coords.heading ?? null,
    timestamp: loc.timestamp ?? Date.now(),
  };
}

async function persistConsumers() {
  try {
    await AsyncStorage.setItem(TRACKING_CONSUMERS_KEY, JSON.stringify(Array.from(activeConsumers)));
  } catch {
    // Non-fatal
  }
}

async function hydrateConsumers(): Promise<Set<TrackingConsumer>> {
  try {
    const raw = await AsyncStorage.getItem(TRACKING_CONSUMERS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as TrackingConsumer[];
      parsed.forEach((c) => activeConsumers.add(c));
    }
  } catch {
    // Ignore storage read errors
  }
  return activeConsumers;
}

async function publishCoordsToActiveShares(coords: TrackedCoordinates): Promise<void> {
  try {
    const shareIds = await getActiveShareIds();
    await Promise.all(shareIds.map((shareId) => updateLiveLocation(shareId, coords)));
    await checkAndEscalateOverdueWatches({
      latitude: coords.latitude,
      longitude: coords.longitude,
    });
  } catch {
    // updateLiveLocation handles offline queuing internally
  }
}

/**
 * Top-level background location task required by expo-task-manager.
 * Runs even when the app is backgrounded or screens unmount while a foreground service is active.
 */
if (Platform.OS !== 'web' && !TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
  TaskManager.defineTask<BackgroundTaskPayload>(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
    if (error || !data?.locations?.length) {
      return;
    }

    const latest = data.locations[data.locations.length - 1];
    if (!latest?.coords) {
      return;
    }

    const coords = toTrackedCoordinates(latest);
    notifyListeners(coords);
    await publishCoordsToActiveShares(coords);
  });
}

/**
 * Opens Android/iOS app settings so the user can grant or upgrade location permissions.
 */
export async function openAppLocationSettings(): Promise<void> {
  try {
    await Linking.openSettings();
  } catch {
    Alert.alert(
      'Settings Unavailable',
      'Could not open device settings automatically. Please open Settings > Apps > SafeNest > Permissions > Location.'
    );
  }
}

function showPermissionRecoveryAlert(title: string, message: string, canAskAgain: boolean) {
  const hint = canAskAgain
    ? message
    : `${message}\n\nPermission was permanently denied or restricted. Please enable Location access in Android Settings.`;

  Alert.alert(title, hint, [
    { text: 'Not Now', style: 'cancel' },
    {
      text: 'Open Settings',
      onPress: () => {
        void openAppLocationSettings();
      },
    },
  ]);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Location request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Requests foreground location permission, verifies Precise (GNSS) accuracy on Android 12+,
 * and verifies device GPS services are enabled.
 */
export async function ensureForegroundLocationPermission(
  featureName: string,
  options: { silent?: boolean } = {}
): Promise<LocationPermissionResult> {
  const { silent = false } = options;

  try {
    let current = await Location.getForegroundPermissionsAsync();
    if (!current.granted) {
      current = await Location.requestForegroundPermissionsAsync();
    }

    if (!current.granted) {
      if (!silent) {
        showPermissionRecoveryAlert(
          'Location Permission Required',
          `SafeNest needs location access for ${featureName}. Without it, SafeNest cannot determine your real GPS coordinates.`,
          current.canAskAgain
        );
      }
      return {
        granted: false,
        preciseGranted: false,
        canAskAgain: current.canAskAgain,
        servicesEnabled: false,
        gpsAvailable: false,
      };
    }

    let preciseGranted = Platform.OS !== 'android' || current.android?.accuracy !== 'coarse';
    if (Platform.OS === 'android' && !preciseGranted && current.canAskAgain && !silent) {
      current = await Location.requestForegroundPermissionsAsync();
      preciseGranted = current.android?.accuracy !== 'coarse';
    }

    const servicesEnabled = await Location.hasServicesEnabledAsync();
    if (!servicesEnabled) {
      if (!silent) {
        showPermissionRecoveryAlert(
          'Device GPS Is Turned Off',
          `Location permission is granted, but your device Location (GPS) toggle is currently OFF. Turn on Location services for ${featureName}.`,
          true
        );
      }
      return {
        granted: true,
        preciseGranted,
        canAskAgain: current.canAskAgain,
        servicesEnabled: false,
        gpsAvailable: false,
      };
    }

    let gpsAvailable = true;
    try {
      const providerStatus = await Location.getProviderStatusAsync();
      if (Platform.OS === 'android' && providerStatus.gpsAvailable === false) {
        gpsAvailable = false;
      }
    } catch {
      // Assume available if status check is unsupported
    }

    return {
      granted: true,
      preciseGranted,
      canAskAgain: current.canAskAgain,
      servicesEnabled: true,
      gpsAvailable,
    };
  } catch {
    if (!silent) {
      Alert.alert(
        'Location Check Failed',
        `SafeNest could not verify location permissions for ${featureName}. Please check your device Location settings.`
      );
    }
    return {
      granted: false,
      preciseGranted: false,
      canAskAgain: false,
      servicesEnabled: false,
      gpsAvailable: false,
    };
  }
}

/**
 * Requests Android/iOS background location permission ("Allow all the time") with prominent rationale
 * and Android Settings recovery if declined.
 */
export async function ensureBackgroundLocationPermission(
  options: { promptUser?: boolean } = {}
): Promise<{ granted: boolean; canAskAgain: boolean }> {
  const { promptUser = true } = options;

  if (Platform.OS === 'web') {
    return { granted: false, canAskAgain: false };
  }

  try {
    const existing = await Location.getBackgroundPermissionsAsync();
    if (existing.granted) {
      return { granted: true, canAskAgain: existing.canAskAgain };
    }

    if (!promptUser || backgroundPermissionPromptedInSession) {
      return { granted: false, canAskAgain: existing.canAskAgain };
    }

    backgroundPermissionPromptedInSession = true;

    const proceed = await new Promise<boolean>((resolve) => {
      Alert.alert(
        'Enable Background Safety Tracking',
        'To ensure uninterrupted background tracking even if Android stops the foreground notification, select "Allow all the time" on the next permission screen.',
        [
          { text: 'Use Foreground Service', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Continue', onPress: () => resolve(true) },
        ],
        { cancelable: false }
      );
    });

    if (!proceed) {
      return { granted: false, canAskAgain: existing.canAskAgain };
    }

    const requested = await Location.requestBackgroundPermissionsAsync();
    if (!requested.granted) {
      showPermissionRecoveryAlert(
        'Background Tracking Limited',
        'SafeNest will still use an Android foreground service notification while active, or you can grant "Allow all the time" in Settings.',
        requested.canAskAgain
      );
    }

    return { granted: requested.granted, canAskAgain: requested.canAskAgain };
  } catch {
    return { granted: false, canAskAgain: false };
  }
}

/**
 * Acquires the device's real GPS/GNSS position using High accuracy without ever inventing coordinates.
 */
export async function acquireRealCurrentPosition(
  featureName: string,
  options: { silent?: boolean; preferFastInitialFix?: boolean } = {}
): Promise<TrackedCoordinates | null> {
  const perm = await ensureForegroundLocationPermission(featureName, options);
  if (!perm.granted || !perm.servicesEnabled) {
    return null;
  }

  // For emergency SOS, use a recent real last-known fix (< 60s, <= 120m accuracy) immediately
  // while the high-accuracy GNSS watcher refines coordinates in parallel.
  if (options.preferFastInitialFix) {
    try {
      const fastLastKnown = await Location.getLastKnownPositionAsync({
        maxAge: 60_000,
        requiredAccuracy: 120,
      });
      if (fastLastKnown) {
        const coords = toTrackedCoordinates(fastLastKnown);
        latestTrackedCoords = coords;
        return coords;
      }
    } catch {
      // Proceed to active GPS lock below
    }
  }

  const highTimeoutMs = options.preferFastInitialFix ? 4500 : 8000;
  try {
    const current = await withTimeout(
      Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
        mayShowUserSettingsDialog: !options.silent,
      }),
      highTimeoutMs
    );
    const coords = toTrackedCoordinates(current);
    latestTrackedCoords = coords;
    return coords;
  } catch {
    // Fallback 1: Balanced fused fix when GNSS lock is blocked indoors
    try {
      const balanced = await withTimeout(
        Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
          mayShowUserSettingsDialog: false,
        }),
        4000
      );
      const coords = toTrackedCoordinates(balanced);
      latestTrackedCoords = coords;
      return coords;
    } catch {
      // Fallback 2: Real last known fix up to 3 minutes old
      try {
        const lastKnown = await Location.getLastKnownPositionAsync({ maxAge: 180_000 });
        if (lastKnown) {
          const coords = toTrackedCoordinates(lastKnown);
          latestTrackedCoords = coords;
          return coords;
        }
      } catch {
        // No valid fix available
      }
    }

    if (!options.silent) {
      Alert.alert(
        'GPS Signal Unavailable',
        `SafeNest could not obtain a real GPS fix for ${featureName}. Please ensure Location (High Accuracy) is enabled and try again.`
      );
    }
    return null;
  }
}

async function ensureForegroundWatcherRunning() {
  if (foregroundSubscription) {
    return;
  }

  foregroundSubscription = await Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.High,
      timeInterval: 3000,
      distanceInterval: 2,
      mayShowUserSettingsDialog: true,
    },
    (next) => {
      const coords = toTrackedCoordinates(next);
      notifyListeners(coords);
      void publishCoordsToActiveShares(coords);
    }
  );
}

async function ensureAndroidNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(apiLevel) || apiLevel < 33) return;
  try {
    const postPerm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!postPerm) return;
    const alreadyGranted = await PermissionsAndroid.check(postPerm);
    if (!alreadyGranted) {
      await PermissionsAndroid.request(postPerm);
    }
  } catch {
    // Non-fatal: Android allows starting foreground location service even if notification banner is suppressed
  }
}

async function startForegroundLocationServiceTask(): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false;
  }

  try {
    const fgPerm = await Location.getForegroundPermissionsAsync();
    if (!fgPerm.granted) {
      return false;
    }

    await ensureAndroidNotificationPermission();

    const alreadyStarted = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    if (alreadyStarted) {
      return true;
    }

    // Android's foregroundService mode in expo-location only requires foreground permission
    // when started while the app is foregrounded — never gate it on ACCESS_BACKGROUND_LOCATION.
    if (Platform.OS === 'android' && AppState.currentState !== 'active') {
      if (!pendingForegroundServiceAppStateSub) {
        pendingForegroundServiceAppStateSub = AppState.addEventListener('change', (state) => {
          if (state === 'active') {
            pendingForegroundServiceAppStateSub?.remove();
            pendingForegroundServiceAppStateSub = null;
            if (activeConsumers.size > 0) {
              void startForegroundLocationServiceTask();
            }
          }
        });
      }
      return false;
    }

    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 4000,
      distanceInterval: 3,
      deferredUpdatesInterval: 0,
      deferredUpdatesDistance: 0,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'SafeNest Live Safety Tracking',
        notificationBody: 'Your real-time high-accuracy GPS location is actively protected.',
        notificationColor: '#059669',
      },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts unified high-accuracy foreground + foreground-service background location tracking.
 * Never fabricates coordinates and never blocks emergency activation on background permission dialogs.
 */
export async function startUnifiedTracking(
  consumer: TrackingConsumer,
  options: {
    featureName: string;
    promptForBackground?: boolean;
    silent?: boolean;
    preferFastInitialFix?: boolean;
  }
): Promise<StartTrackingResult> {
  const perm = await ensureForegroundLocationPermission(options.featureName, { silent: options.silent });
  if (!perm.granted || !perm.servicesEnabled) {
    return {
      started: false,
      backgroundActive: false,
      coords: null,
      limitationMessage: 'Location permission or device GPS is unavailable.',
    };
  }

  await hydrateConsumers();
  activeConsumers.add(consumer);
  await persistConsumers();

  // Start continuous high-accuracy GNSS watcher and Android foreground service immediately
  // so GNSS radio warms up right away even before initial fix settles.
  try {
    await ensureForegroundWatcherRunning();
  } catch {
    // Continue even if foreground watcher fails; background service or single fix may succeed
  }

  const backgroundActive = await startForegroundLocationServiceTask();
  const coords = await acquireRealCurrentPosition(options.featureName, {
    silent: options.silent,
    preferFastInitialFix: options.preferFastInitialFix ?? consumer === 'sos',
  });

  if (!coords) {
    // If no fix yet, clean up consumer unless caller keeps watcher warming up
    activeConsumers.delete(consumer);
    await persistConsumers();
    if (activeConsumers.size === 0) {
      if (foregroundSubscription) {
        foregroundSubscription.remove();
        foregroundSubscription = null;
      }
      if (Platform.OS !== 'web' && backgroundActive) {
        await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => {});
      }
    }
    return {
      started: false,
      backgroundActive: false,
      coords: null,
      limitationMessage: 'Could not acquire a real GPS coordinate. Check GPS signal and try again.',
    };
  }

  // Non-blocking prompt only for non-emergency Live GPS if desired and foreground service didn't start
  if (
    options.promptForBackground !== false &&
    !options.silent &&
    consumer === 'live_gps' &&
    !backgroundActive
  ) {
    void ensureBackgroundLocationPermission({ promptUser: true });
  }

  const limitations: string[] = [];
  if (Platform.OS === 'web') {
    limitations.push('Web browsers only update location while this tab stays active.');
  } else if (!backgroundActive) {
    limitations.push(
      'Background foreground-service is inactive — tracking may pause if you leave the app or lock your screen.'
    );
  }
  if (Platform.OS === 'android' && !perm.preciseGranted) {
    limitations.push(
      'Android location is set to Approximate — enable "Use precise location" in Settings for GNSS accuracy.'
    );
  }
  if (Platform.OS === 'android' && !perm.gpsAvailable) {
    limitations.push(
      'Device GPS hardware provider is unavailable or restricted — coordinates may use Wi-Fi/cell only.'
    );
  }

  return {
    started: true,
    backgroundActive,
    coords,
    limitationMessage: limitations.length > 0 ? limitations.join(' ') : null,
  };
}

/**
 * Stops tracking for a specific consumer and tears down native background/foreground GPS updates
 * once no active tracking consumers remain.
 */
export async function stopUnifiedTracking(consumer: TrackingConsumer): Promise<void> {
  await hydrateConsumers();
  activeConsumers.delete(consumer);
  await persistConsumers();

  if (activeConsumers.size > 0) {
    return;
  }

  if (pendingForegroundServiceAppStateSub) {
    pendingForegroundServiceAppStateSub.remove();
    pendingForegroundServiceAppStateSub = null;
  }

  if (foregroundSubscription) {
    foregroundSubscription.remove();
    foregroundSubscription = null;
  }

  if (Platform.OS !== 'web') {
    try {
      const started = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      if (started) {
        await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
      }
    } catch {
      // Quiet cleanup
    }
  }
}

/**
 * Subscribes a UI screen to updates from the unified location tracker without owning its lifecycle.
 */
export function subscribeToLocationUpdates(listener: LocationListener): () => void {
  listeners.add(listener);
  if (latestTrackedCoords) {
    listener(latestTrackedCoords);
  }
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Returns live status of the unified tracking subsystem.
 */
export async function getUnifiedTrackingStatus(): Promise<{
  isTracking: boolean;
  backgroundActive: boolean;
  consumers: TrackingConsumer[];
  latestCoords: TrackedCoordinates | null;
}> {
  await hydrateConsumers();
  let backgroundActive = false;
  if (Platform.OS !== 'web') {
    try {
      backgroundActive = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    } catch {
      backgroundActive = false;
    }
  }

  const isTracking = activeConsumers.size > 0 || foregroundSubscription !== null || backgroundActive;
  return {
    isTracking,
    backgroundActive,
    consumers: Array.from(activeConsumers),
    latestCoords: latestTrackedCoords,
  };
}
