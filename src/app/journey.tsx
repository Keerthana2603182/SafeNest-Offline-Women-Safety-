import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Ionicons } from '@expo/vector-icons';

import { DarkMapStyle, Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import {
  acquireRealCurrentPosition,
  openAppLocationSettings,
  startUnifiedTracking,
  stopUnifiedTracking,
  subscribeToLocationUpdates,
} from '@/lib/location-tracking';
import {
  acknowledgeDeviationSafe,
  autocompletePlaces,
  createInitialDeviationState,
  DeviationMonitorState,
  escalateDeviationNow,
  fetchPlannedRoute,
  formatDistanceMeters,
  formatDurationSeconds,
  GeocodedPlace,
  geocodePlace,
  PlannedRoute,
} from '@/lib/route-deviation';
import {
  AlertDispatchRecord,
  buildEmergencyAlertMessage,
  buildManualSmsUri,
  buildTrackingUrl,
  cancelSafetyWatch,
  clearDeviationMonitorState,
  clearPersistentTimer,
  dispatchEmergencyAlert,
  endJourney,
  filterSelectedContacts,
  getActiveJourney,
  getDeviationMonitorState,
  JourneyPublicInfo,
  JourneySession,
  markJourneyArrival,
  markSafetyWatchArrived,
  recordRouteDeviationEvent,
  registerSafetyWatch,
  saveActiveJourney,
  saveDeviationMonitorState,
  savePersistentTimer,
  startLiveSharing,
  subscribeToAlertDispatch,
  subscribeToDeviationState,
  TrailPoint,
  TrustedContact,
  updateActiveJourneyRoute,
  updateLiveDeviationStatus,
  updateLiveSharingJourneyArrival,
} from '@/lib/safety-service';

// Safe platform-aware map loading
let MapViewComponent: any = null;
let MarkerComponent: any = null;
let CircleComponent: any = null;
let PolylineComponent: any = null;

if (Platform.OS !== 'web') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Maps = require('react-native-maps');
    MapViewComponent = Maps.default;
    MarkerComponent = Maps.Marker;
    CircleComponent = Maps.Circle;
    PolylineComponent = Maps.Polyline;
  } catch {
    // Quiet fallback
  }
}

const STORAGE_KEY_CONTACTS = 'safenest_trusted_contacts';
const DURATION_PRESETS = [15, 30, 45, 60, 90];
const CONFIRMATION_PRESETS = [30, 45, 60, 90];

function nowEpochMs(): number {
  return Date.now();
}

function buildJourneySession(params: {
  shareId: string;
  watchId: string;
  journeyType: string;
  pickup: string;
  destination: string;
  plannedRoute?: PlannedRoute | null;
  deviationConfirmationSeconds: number;
  durationMinutes: number;
  driverName: string;
  driverPhone: string;
  vehiclePlate: string;
  vehicleModel: string;
  rideReference: string;
  notes: string;
  selectedContactIds: string[];
}): JourneySession {
  const now = nowEpochMs();
  const etaTimestamp = now + params.durationMinutes * 60 * 1000;
  const driverName = params.driverName.trim();
  const driverPhone = params.driverPhone.trim();
  const vehiclePlate = params.vehiclePlate.trim().toUpperCase();
  const vehicleModel = params.vehicleModel.trim();
  const rideReference = params.rideReference.trim();
  const notes = params.notes.trim();

  return {
    id: `jn_${now}`,
    shareId: params.shareId,
    watchId: params.watchId,
    journeyName: params.journeyType,
    pickup: params.plannedRoute?.pickup.label || params.pickup.trim() || 'Current Location',
    destination: params.plannedRoute?.destination.label || params.destination.trim(),
    ...(params.plannedRoute
      ? {
          pickupCoords: {
            latitude: params.plannedRoute.pickup.latitude,
            longitude: params.plannedRoute.pickup.longitude,
          },
          destinationCoords: {
            latitude: params.plannedRoute.destination.latitude,
            longitude: params.plannedRoute.destination.longitude,
          },
          plannedRoute: params.plannedRoute.polyline,
          routeDistanceMeters: params.plannedRoute.distanceMeters,
          routeDurationSeconds: params.plannedRoute.durationSeconds,
          routeProvider: params.plannedRoute.provider,
        }
      : {}),
    deviationConfirmationSeconds: params.deviationConfirmationSeconds,
    expectedDurationMinutes: params.durationMinutes,
    etaTimestamp,
    ...(driverName ? { driverName } : {}),
    ...(driverPhone ? { driverPhone } : {}),
    ...(vehiclePlate ? { vehiclePlate } : {}),
    ...(vehicleModel ? { vehicleModel } : {}),
    ...(rideReference ? { rideReference } : {}),
    ...(notes ? { notes } : {}),
    selectedContactIds: params.selectedContactIds,
    consentGivenAt: now,
    startedAt: now,
    arrivedSafely: false,
    status: 'active',
  };
}

function buildJourneyPublicInfo(params: {
  journeyType: string;
  pickup: string;
  destination: string;
  plannedRoute?: PlannedRoute | null;
  durationMinutes: number;
  driverName: string;
  driverPhone: string;
  vehiclePlate: string;
  vehicleModel: string;
  rideReference: string;
  notes: string;
  etaTimestamp: number;
}): JourneyPublicInfo {
  const driverName = params.driverName.trim();
  const driverPhone = params.driverPhone.trim();
  const vehiclePlate = params.vehiclePlate.trim().toUpperCase();
  const vehicleModel = params.vehicleModel.trim();
  const rideReference = params.rideReference.trim();
  const notes = params.notes.trim();

  return {
    journeyName: params.journeyType,
    pickup: params.plannedRoute?.pickup.label || params.pickup.trim() || 'Current Location',
    destination: params.plannedRoute?.destination.label || params.destination.trim(),
    ...(params.plannedRoute
      ? {
          pickupCoords: {
            latitude: params.plannedRoute.pickup.latitude,
            longitude: params.plannedRoute.pickup.longitude,
          },
          destinationCoords: {
            latitude: params.plannedRoute.destination.latitude,
            longitude: params.plannedRoute.destination.longitude,
          },
          plannedRoute: params.plannedRoute.polyline,
          routeDistanceMeters: params.plannedRoute.distanceMeters,
          routeDurationSeconds: params.plannedRoute.durationSeconds,
          routeProvider: params.plannedRoute.provider,
        }
      : {}),
    expectedDurationMinutes: params.durationMinutes,
    etaTimestamp: params.etaTimestamp,
    ...(driverName ? { driverName } : {}),
    ...(driverPhone ? { driverPhone } : {}),
    ...(vehiclePlate ? { vehiclePlate } : {}),
    ...(vehicleModel ? { vehicleModel } : {}),
    ...(rideReference ? { rideReference } : {}),
    arrivedSafely: false,
    ...(notes ? { notes } : {}),
  };
}

function createIdSuffix(prefix: string): string {
  return `${prefix}_${Date.now()}`;
}

export default function JourneyScreen() {
  const router = useRouter();

  // Active Journey state
  const [activeJourney, setActiveJourney] = useState<JourneySession | null>(null);
  const [elapsedMinutes, setElapsedMinutes] = useState(0);

  // Form inputs for starting a journey
  const [journeyType, setJourneyType] = useState('Cab Ride (Uber / Ola)');
  const [destination, setDestination] = useState('');
  const [pickup, setPickup] = useState('Current GPS Location');
  const [selectedDestinationPlace, setSelectedDestinationPlace] = useState<GeocodedPlace | null>(null);
  const [destSuggestions, setDestSuggestions] = useState<GeocodedPlace[]>([]);
  const [destSearchLoading, setDestSearchLoading] = useState(false);
  const [destSearchError, setDestSearchError] = useState<string | null>(null);
  const [destNoResults, setDestNoResults] = useState(false);
  const [destSearchNonce, setDestSearchNonce] = useState(0);
  const [fullScreenMapVisible, setFullScreenMapVisible] = useState(false);
  const [pickupGpsLoading, setPickupGpsLoading] = useState(false);
  const [pickupLocationError, setPickupLocationError] = useState<string | null>(null);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');
  const [rideReference, setRideReference] = useState('');
  const [notes, setNotes] = useState('');
  const [starting, setStarting] = useState(false);

  // Route calculation & deviation detection
  const [plannedRoute, setPlannedRoute] = useState<PlannedRoute | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [confirmationSeconds, setConfirmationSeconds] = useState(45);
  const suppressAutocompleteRef = useRef(false);
  const fullMapRef = useRef<any>(null);
  const [deviationState, setDeviationState] = useState<DeviationMonitorState>(() =>
    createInitialDeviationState()
  );
  const [deviationCountdown, setDeviationCountdown] = useState(0);
  const [actualTrail, setActualTrail] = useState<TrailPoint[]>([]);
  const [lastUpdatedLabel, setLastUpdatedLabel] = useState('Waiting for GPS...');
  const [deviationDispatch, setDeviationDispatch] = useState<AlertDispatchRecord | null>(null);

  // Contact selection & pre-share review/consent
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [reviewModalVisible, setReviewModalVisible] = useState(false);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [journeyDispatch, setJourneyDispatch] = useState<AlertDispatchRecord | null>(null);

  // Live GPS tracking during journey
  const [currentCoords, setCurrentCoords] = useState<{
    latitude: number;
    longitude: number;
    accuracy: number | null;
    timestamp?: number;
  } | null>(null);

  const [journeyLimitation, setJourneyLimitation] = useState<string | null>(null);
  const locationUnsubRef = useRef<(() => void) | null>(null);
  const dispatchUnsubRef = useRef<(() => void) | null>(null);
  const deviationUnsubRef = useRef<(() => void) | null>(null);
  const shareIdRef = useRef<string | null>(null);
  const lastPromptedEventRef = useRef<string | null>(null);
  const escalatingDeviationRef = useRef(false);

  // Check for existing active journey, deviation state, and saved contacts on load
  useEffect(() => {
    async function init() {
      try {
        const rawContacts = await SecureStore.getItemAsync(STORAGE_KEY_CONTACTS);
        if (rawContacts) {
          const parsed = JSON.parse(rawContacts) as TrustedContact[];
          setContacts(parsed);
          setSelectedContactIds(filterSelectedContacts(parsed).map((c) => c.id));
        }
      } catch {
        // Fallback
      }

      const [existing, savedDeviation] = await Promise.all([
        getActiveJourney(),
        getDeviationMonitorState(),
      ]);
      setDeviationState(savedDeviation);

      if (existing) {
        setActiveJourney(existing);
        shareIdRef.current = existing.shareId;
        const result = await startUnifiedTracking('journey', {
          featureName: 'Journey Mode',
          promptForBackground: false,
          silent: true,
        });
        if (result.coords) {
          setCurrentCoords(result.coords);
          setActualTrail([
            {
              latitude: result.coords.latitude,
              longitude: result.coords.longitude,
              accuracy: result.coords.accuracy,
              timestamp: result.coords.timestamp ?? nowEpochMs(),
            },
          ]);
        }
        setJourneyLimitation(result.limitationMessage);
      } else {
        const previewGps = await acquireRealCurrentPosition('Journey Mode', { silent: true });
        if (previewGps) {
          setCurrentCoords(previewGps);
          setPickupLocationError(null);
        }
      }
    }
    void init();

    locationUnsubRef.current = subscribeToLocationUpdates((next) => {
      const sampleTs = next.timestamp ?? nowEpochMs();
      setCurrentCoords(next);
      setLastUpdatedLabel('Just now');
      setActualTrail((prev) => {
        const last = prev[prev.length - 1];
        if (
          last &&
          sampleTs - last.timestamp < 5000 &&
          Math.abs(last.latitude - next.latitude) < 0.00005 &&
          Math.abs(last.longitude - next.longitude) < 0.00005
        ) {
          return prev;
        }
        const appended: TrailPoint[] = [
          ...prev,
          {
            latitude: next.latitude,
            longitude: next.longitude,
            accuracy: next.accuracy,
            timestamp: sampleTs,
          },
        ];
        return appended.length > 60 ? appended.slice(appended.length - 60) : appended;
      });
    });

    deviationUnsubRef.current = subscribeToDeviationState((nextState) => {
      setDeviationState(nextState);
    });

    return () => {
      locationUnsubRef.current?.();
      locationUnsubRef.current = null;
      dispatchUnsubRef.current?.();
      dispatchUnsubRef.current = null;
      deviationUnsubRef.current?.();
      deviationUnsubRef.current = null;
    };
  }, []);

  // Elapsed time + GPS freshness ticker
  useEffect(() => {
    if (!activeJourney) return;
    const interval = setInterval(() => {
      const elapsed = Math.floor((nowEpochMs() - activeJourney.startedAt) / 60000);
      setElapsedMinutes(elapsed);
      if (currentCoords?.timestamp) {
        const secs = Math.max(0, Math.round((nowEpochMs() - currentCoords.timestamp) / 1000));
        setLastUpdatedLabel(secs <= 2 ? 'Just now' : `${secs}s ago`);
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [activeJourney, currentCoords]);

  // Vibrate once per new awaiting_confirmation deviation event + tick countdown
  useEffect(() => {
    if (
      deviationState.status !== 'awaiting_confirmation' ||
      !deviationState.confirmationDeadline
    ) {
      return;
    }

    if (
      deviationState.eventId &&
      lastPromptedEventRef.current !== deviationState.eventId
    ) {
      lastPromptedEventRef.current = deviationState.eventId;
      if (Platform.OS !== 'web') {
        try {
          Vibration.vibrate([0, 350, 150, 350]);
        } catch {
          // Quiet vibration fallback
        }
      }
    }

    const updateTicker = () => {
      const deadline = deviationState.confirmationDeadline;
      if (!deadline) return;
      const remaining = Math.max(0, Math.ceil((deadline - nowEpochMs()) / 1000));
      setDeviationCountdown(remaining);
      if (remaining <= 0 && !escalatingDeviationRef.current) {
        void handleEscalateDeviation();
      }
    };

    const initialTimer = setTimeout(updateTicker, 0);
    const timer = setInterval(updateTicker, 1000);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviationState.status, deviationState.confirmationDeadline, deviationState.eventId]);

  function handleDestinationChange(txt: string) {
    setDestination(txt);
    setSelectedDestinationPlace(null);
    setPlannedRoute(null);
    if (txt.trim().length < 2) {
      setDestSuggestions([]);
      setDestSearchLoading(false);
      setDestSearchError(null);
      setDestNoResults(false);
    } else {
      setDestSearchError(null);
      setDestNoResults(false);
    }
  }

  // Real debounced destination autocomplete while typing
  useEffect(() => {
    if (activeJourney) return;
    if (suppressAutocompleteRef.current) {
      suppressAutocompleteRef.current = false;
      return;
    }

    const trimmed = destination.trim();
    if (trimmed.length < 2) {
      return;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;

    const timer = setTimeout(() => {
      setDestSearchLoading(true);
      setDestSearchError(null);
      setDestNoResults(false);
      void (async () => {
        try {
          const results = await autocompletePlaces(trimmed, {
            biasCoords: currentCoords,
            limit: 6,
            signal: controller?.signal,
          });
          if (controller?.signal.aborted) return;
          setDestSuggestions(results);
          setDestNoResults(results.length === 0);
        } catch (err) {
          if (controller?.signal.aborted) return;
          const msg =
            err instanceof Error
              ? err.message
              : 'Could not reach place search service. Check your internet connection.';
          setDestSearchError(msg);
          setDestSuggestions([]);
        } finally {
          if (!controller?.signal.aborted) {
            setDestSearchLoading(false);
          }
        }
      })();
    }, 350);

    return () => {
      clearTimeout(timer);
      controller?.abort();
    };
  }, [destination, activeJourney, currentCoords, destSearchNonce]);

  async function handleRefreshPickupGps() {
    setPickupGpsLoading(true);
    setPickupLocationError(null);
    const pos = await acquireRealCurrentPosition('Journey Pickup Location', { silent: false });
    if (pos) {
      setCurrentCoords(pos);
      setPickup('Current GPS Location');
      setPlannedRoute(null);
      if (selectedDestinationPlace) {
        void resolveRouteForInputs(true, selectedDestinationPlace, pos);
      }
    } else {
      setPickupLocationError('Location permission or GPS is off. Enable location or enter pickup manually.');
    }
    setPickupGpsLoading(false);
  }

  function handleSelectDestinationSuggestion(place: GeocodedPlace) {
    suppressAutocompleteRef.current = true;
    const displayLabel = place.label || place.name || '';
    setDestination(displayLabel);
    setSelectedDestinationPlace(place);
    setDestSuggestions([]);
    setDestSearchError(null);
    setDestNoResults(false);
    void resolveRouteForInputs(true, place);
  }

  async function resolveRouteForInputs(
    silentAlert = false,
    destOverride?: GeocodedPlace | null,
    pickupPosOverride?: { latitude: number; longitude: number; accuracy: number | null } | null
  ): Promise<PlannedRoute | null> {
    const activeDestPlace = destOverride ?? selectedDestinationPlace;
    if (!destination.trim() && !activeDestPlace) {
      if (!silentAlert) {
        Alert.alert('Missing Destination', 'Enter a destination address or "lat, lng" first.');
      }
      return null;
    }

    setRouteLoading(true);
    setRouteError(null);
    try {
      const gpsBias =
        pickupPosOverride ||
        currentCoords ||
        (await acquireRealCurrentPosition('Route Calculation', { silent: true }));
      if (gpsBias && !currentCoords) {
        setCurrentCoords(gpsBias);
      }
      const normalizedPickup = pickup.trim().toLowerCase();
      const useGpsPickup =
        !normalizedPickup ||
        normalizedPickup.includes('current gps') ||
        normalizedPickup.includes('current location');

      let resolvedPickup: GeocodedPlace;
      if (useGpsPickup) {
        const realPos =
          pickupPosOverride || gpsBias || (await acquireRealCurrentPosition('Journey Pickup GPS'));
        if (!realPos) {
          const permMsg = 'Enable Location permission or enter an explicit pickup address / coordinates.';
          setPickupLocationError(permMsg);
          setRouteError(permMsg);
          return null;
        }
        setPickupLocationError(null);
        resolvedPickup = {
          label: 'Current GPS Location',
          latitude: realPos.latitude,
          longitude: realPos.longitude,
          source: 'gps',
        };
      } else {
        const pickupMatches = await geocodePlace(pickup, { biasCoords: gpsBias });
        if (pickupMatches.length === 0) {
          setRouteError(`Could not find pickup location "${pickup}". Try a fuller address or "lat, lng".`);
          return null;
        }
        resolvedPickup = pickupMatches[0];
      }

      let resolvedDest: GeocodedPlace;
      if (activeDestPlace) {
        resolvedDest = activeDestPlace;
      } else {
        const destMatches = await geocodePlace(destination, { biasCoords: resolvedPickup });
        if (destMatches.length === 0) {
          setRouteError(`Could not find destination "${destination}". Select a suggestion or enter "lat, lng".`);
          return null;
        }
        resolvedDest = destMatches[0];
        setSelectedDestinationPlace(resolvedDest);
      }

      const profile = journeyType.toLowerCase().includes('walk') ? 'foot' : 'driving';
      const route = await fetchPlannedRoute(resolvedPickup, resolvedDest, { profile });
      setPlannedRoute(route);

      const estMinutes = Math.max(5, Math.min(180, Math.ceil(route.durationSeconds / 60)));
      setDurationMinutes(estMinutes);
      return route;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to calculate route right now.';
      setRouteError(msg);
      if (!silentAlert) {
        Alert.alert('Route Calculation Unavailable', msg);
      }
      return null;
    } finally {
      setRouteLoading(false);
    }
  }

  async function handleAcknowledgeDeviationSafe() {
    if (!activeJourney) return;
    const now = nowEpochMs();
    const updated = acknowledgeDeviationSafe(deviationState, now);
    setDeviationState(updated);
    await saveDeviationMonitorState(updated);
    await updateLiveDeviationStatus(activeJourney.shareId, {
      status: 'acknowledged_safe',
      distanceMeters: updated.distanceMeters,
      detectedAt: updated.detectedAt,
      resolvedAt: now,
      eventId: updated.eventId,
    });
    if (updated.eventId) {
      await recordRouteDeviationEvent({
        id: updated.eventId,
        shareId: activeJourney.shareId,
        journeyId: activeJourney.id,
        status: 'acknowledged_safe',
        distanceMeters: updated.distanceMeters,
        latitude: currentCoords?.latitude,
        longitude: currentCoords?.longitude,
        accuracy: currentCoords?.accuracy ?? null,
        detectedAt: updated.detectedAt ?? now,
        resolvedAt: now,
      });
    }
    Alert.alert(
      'Confirmed Safe',
      'Deviation check cleared for intentional detour. Monitoring resumes smoothly.'
    );
  }

  async function handleRecalculateFromCurrent() {
    if (!activeJourney || !activeJourney.destinationCoords) return;
    const pos =
      currentCoords || (await acquireRealCurrentPosition('Route Recalculation', { silent: true }));
    if (!pos) return;
    setRouteLoading(true);
    try {
      const profile = activeJourney.journeyName.toLowerCase().includes('walk') ? 'foot' : 'driving';
      const route = await fetchPlannedRoute(
        {
          label: 'Current GPS Position',
          latitude: pos.latitude,
          longitude: pos.longitude,
          source: 'gps',
        },
        {
          label: activeJourney.destination,
          latitude: activeJourney.destinationCoords.latitude,
          longitude: activeJourney.destinationCoords.longitude,
          source: 'nominatim',
        },
        { profile }
      );
      await updateActiveJourneyRoute(activeJourney.id, {
        pickupCoords: { latitude: route.pickup.latitude, longitude: route.pickup.longitude },
        destinationCoords: {
          latitude: route.destination.latitude,
          longitude: route.destination.longitude,
        },
        plannedRoute: route.polyline,
        routeDistanceMeters: route.distanceMeters,
        routeDurationSeconds: route.durationSeconds,
        routeProvider: route.provider,
      });
      setActiveJourney((prev) =>
        prev
          ? {
              ...prev,
              plannedRoute: route.polyline,
              routeDistanceMeters: route.distanceMeters,
              routeDurationSeconds: route.durationSeconds,
            }
          : null
      );
      setDeviationState(createInitialDeviationState());
      await updateLiveDeviationStatus(activeJourney.shareId, {
        status: 'on_route',
        distanceMeters: 0,
      });
      Alert.alert(
        'Route Recalculated',
        `Updated route (${formatDistanceMeters(route.distanceMeters)}, ~${formatDurationSeconds(route.durationSeconds)}).`
      );
    } catch {
      Alert.alert('Recalculation Failed', 'Could not fetch updated road route right now.');
    } finally {
      setRouteLoading(false);
    }
  }

  async function handleEscalateDeviation() {
    if (!activeJourney || escalatingDeviationRef.current) return;
    escalatingDeviationRef.current = true;
    try {
      const now = nowEpochMs();
      const escalated = escalateDeviationNow(deviationState, now);
      setDeviationState(escalated);
      await saveDeviationMonitorState(escalated);

      const eventId = escalated.eventId || `dev_${now}`;
      await updateLiveDeviationStatus(activeJourney.shareId, {
        status: 'escalated',
        distanceMeters: escalated.distanceMeters,
        detectedAt: escalated.detectedAt ?? now,
        escalatedAt: now,
        eventId,
      });

      const chosenContacts = filterSelectedContacts(contacts, activeJourney.selectedContactIds);
      let dispatchRec: AlertDispatchRecord | null = null;
      if (chosenContacts.length > 0) {
        dispatchRec = await dispatchEmergencyAlert({
          shareId: activeJourney.shareId,
          type: 'deviation',
          idempotencyKey: `deviation:${activeJourney.shareId}:${eventId}`,
          contacts: chosenContacts,
          coords: currentCoords
            ? { latitude: currentCoords.latitude, longitude: currentCoords.longitude }
            : null,
          journey: {
            journeyName: activeJourney.journeyName,
            pickup: activeJourney.pickup,
            destination: activeJourney.destination,
            driverName: activeJourney.driverName,
            driverPhone: activeJourney.driverPhone,
            vehiclePlate: activeJourney.vehiclePlate,
            vehicleModel: activeJourney.vehicleModel,
            rideReference: activeJourney.rideReference,
            expectedDurationMinutes: activeJourney.expectedDurationMinutes,
            etaTimestamp:
              activeJourney.etaTimestamp ??
              activeJourney.startedAt + activeJourney.expectedDurationMinutes * 60 * 1000,
            notes: activeJourney.notes,
            deviationMeters: escalated.distanceMeters,
          },
        });
        setDeviationDispatch(dispatchRec);
        dispatchUnsubRef.current?.();
        dispatchUnsubRef.current = subscribeToAlertDispatch(dispatchRec.id, (updated) => {
          if (updated) setDeviationDispatch(updated);
        });
      }

      await recordRouteDeviationEvent({
        id: eventId,
        shareId: activeJourney.shareId,
        journeyId: activeJourney.id,
        status: 'escalated',
        distanceMeters: escalated.distanceMeters,
        latitude: currentCoords?.latitude,
        longitude: currentCoords?.longitude,
        accuracy: currentCoords?.accuracy ?? null,
        detectedAt: escalated.detectedAt ?? now,
        escalatedAt: now,
        ...(dispatchRec ? { dispatchId: dispatchRec.id } : {}),
      });
    } finally {
      escalatingDeviationRef.current = false;
    }
  }

  function handleDeviationManualSms() {
    if (!activeJourney) return;
    const chosenContacts = filterSelectedContacts(contacts, activeJourney.selectedContactIds);
    const trackingUrl = buildTrackingUrl(activeJourney.shareId);
    const message =
      deviationDispatch?.messagePreview ||
      buildEmergencyAlertMessage({
        type: 'deviation',
        trackingUrl,
        coords: currentCoords
          ? { latitude: currentCoords.latitude, longitude: currentCoords.longitude }
          : null,
        timestamp: nowEpochMs(),
        journey: {
          journeyName: activeJourney.journeyName,
          pickup: activeJourney.pickup,
          destination: activeJourney.destination,
          driverName: activeJourney.driverName,
          driverPhone: activeJourney.driverPhone,
          vehiclePlate: activeJourney.vehiclePlate,
          vehicleModel: activeJourney.vehicleModel,
          rideReference: activeJourney.rideReference,
          expectedDurationMinutes: activeJourney.expectedDurationMinutes,
          etaTimestamp:
            activeJourney.etaTimestamp ??
            activeJourney.startedAt + activeJourney.expectedDurationMinutes * 60 * 1000,
          notes: activeJourney.notes,
          deviationMeters: deviationState.distanceMeters,
        },
      });
    const smsUri = buildManualSmsUri(chosenContacts, message);
    void Linking.openURL(smsUri).catch(() => {
      void Share.share({ message });
    });
  }

  function toggleSelectedContact(id: string) {
    setSelectedContactIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleStartJourney() {
    if (!destination.trim()) {
      Alert.alert('Missing Destination', 'Please provide an intended destination or landmark.');
      return;
    }

    if (!plannedRoute) {
      await resolveRouteForInputs(true);
    }

    setConsentAccepted(false);
    setReviewModalVisible(true);
  }

  async function executeStartJourney() {
    if (!consentAccepted) {
      Alert.alert('Consent Required', 'Please confirm explicit consent before sharing your live journey.');
      return;
    }

    setReviewModalVisible(false);
    setStarting(true);
    try {
      // 1. Start unified foreground + background location tracking (never block on background permission modal)
      const trackResult = await startUnifiedTracking('journey', {
        featureName: 'Journey Mode',
        promptForBackground: false,
      });

      if (!trackResult.started || !trackResult.coords) {
        return;
      }

      const initialCoords = trackResult.coords;
      setCurrentCoords(initialCoords);
      setActualTrail([
        {
          latitude: initialCoords.latitude,
          longitude: initialCoords.longitude,
          accuracy: initialCoords.accuracy,
          timestamp: initialCoords.timestamp ?? nowEpochMs(),
        },
      ]);
      setLastUpdatedLabel('Just now');
      setJourneyLimitation(trackResult.limitationMessage);

      const watchId = createIdSuffix('watch');
      const now = nowEpochMs();
      const etaTimestamp = now + durationMinutes * 60 * 1000;
      const chosenContacts = filterSelectedContacts(contacts, selectedContactIds);

      const publicJourney = buildJourneyPublicInfo({
        journeyType,
        pickup,
        destination,
        plannedRoute,
        durationMinutes,
        driverName,
        driverPhone,
        vehiclePlate,
        vehicleModel,
        rideReference,
        notes,
        etaTimestamp,
      });

      // 2. Start Firebase Live Sharing with full journey, cab, & planned route metadata
      const noteSummary = `Journey: ${journeyType} to ${destination}${vehiclePlate ? ` [${vehiclePlate.toUpperCase()}]` : ''}`;
      const { shareId } = await startLiveSharing({
        initialCoords,
        note: noteSummary,
        durationMinutes: Math.max(60, durationMinutes * 2),
        journey: publicJourney,
        consumer: 'journey',
      });

      shareIdRef.current = shareId;
      await clearDeviationMonitorState();
      setDeviationDispatch(null);

      // 3. Build & persist journey session + Safe Arrival Watch (operates even when app is closed)
      const newJourney = buildJourneySession({
        shareId,
        watchId,
        journeyType,
        pickup,
        destination,
        plannedRoute,
        deviationConfirmationSeconds: confirmationSeconds,
        durationMinutes,
        driverName,
        driverPhone,
        vehiclePlate,
        vehicleModel,
        rideReference,
        notes,
        selectedContactIds: chosenContacts.map((c) => c.id),
      });

      await saveActiveJourney(newJourney);
      setActiveJourney(newJourney);

      await registerSafetyWatch({
        watchId,
        shareId,
        etaTimestamp,
        selectedContactIds: chosenContacts.map((c) => c.id),
        journey: publicJourney,
      });

      await savePersistentTimer({
        isActive: true,
        initialSeconds: durationMinutes * 60,
        targetEndTime: etaTimestamp,
        activityNote: `${journeyType}: ${pickup.trim() || 'Current Location'} → ${destination.trim()}`,
        startedAt: now,
        status: 'running',
        watchId,
        shareId,
      });

      // 4. Automatically dispatch complete journey details to selected contacts with honest status tracking
      if (chosenContacts.length > 0) {
        const dispatchRecord = await dispatchEmergencyAlert({
          shareId,
          type: 'journey',
          idempotencyKey: `journey:${newJourney.id}`,
          contacts: chosenContacts,
          coords: initialCoords,
          journey: publicJourney,
        });
        setJourneyDispatch(dispatchRecord);
        dispatchUnsubRef.current?.();
        dispatchUnsubRef.current = subscribeToAlertDispatch(dispatchRecord.id, (updated) => {
          if (updated) setJourneyDispatch(updated);
        });
        if (
          dispatchRecord.overallStatus === 'provider_unconfigured' ||
          dispatchRecord.overallStatus === 'failed'
        ) {
          void dispatchJourneySMS(newJourney, shareId, initialCoords);
        }
      }

      if (Platform.OS !== 'web') {
        Vibration.vibrate(150);
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Unexpected error';
      Alert.alert('Error', `Could not initialize Journey Mode session: ${detail}`);
    } finally {
      setStarting(false);
    }
  }

  async function dispatchJourneySMS(
    journey: JourneySession,
    shareId: string,
    coordsOverride?: { latitude: number; longitude: number; accuracy?: number | null } | null
  ) {
    const trackingUrl = buildTrackingUrl(shareId);
    const chosenContacts = filterSelectedContacts(contacts, journey.selectedContactIds);
    const text = buildEmergencyAlertMessage({
      type: 'journey',
      trackingUrl,
      coords: coordsOverride ?? currentCoords,
      timestamp: Date.now(),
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
        arrivedSafely: journey.arrivedSafely,
        notes: journey.notes,
      },
    });
    const smsUrl = buildManualSmsUri(chosenContacts, text);

    try {
      await Linking.openURL(smsUrl);
    } catch {
      try {
        await Share.share({ message: text });
      } catch {
        // Quiet
      }
    }
  }

  function handleConfirmSafeArrival() {
    if (!activeJourney) return;

    Alert.alert(
      'Confirm Safe Arrival? 🏡',
      'This will mark your journey & arrival watch as safe and notify your selected contacts. Live location sharing stays active until you manually tap "End Journey & Stop Sharing".',
      [
        { text: 'Keep In Transit', style: 'cancel' },
        {
          text: 'I Am Safe Here',
          onPress: async () => {
            await markJourneyArrival(activeJourney.id);
            if (activeJourney.watchId) {
              await markSafetyWatchArrived(activeJourney.watchId);
            }
            await clearPersistentTimer();
            await updateLiveSharingJourneyArrival(activeJourney.shareId, true);
            setActiveJourney((prev) => (prev ? { ...prev, arrivedSafely: true } : null));

            const chosenContacts = filterSelectedContacts(contacts, activeJourney.selectedContactIds);
            if (chosenContacts.length > 0) {
              void dispatchEmergencyAlert({
                shareId: activeJourney.shareId,
                type: 'arrival',
                idempotencyKey: `arrival:${activeJourney.id}`,
                contacts: chosenContacts,
                coords: currentCoords,
                journey: {
                  journeyName: activeJourney.journeyName,
                  pickup: activeJourney.pickup,
                  destination: activeJourney.destination,
                  expectedDurationMinutes: activeJourney.expectedDurationMinutes,
                  etaTimestamp: activeJourney.etaTimestamp ?? Date.now(),
                  arrivedSafely: true,
                },
              });
            }

            Alert.alert(
              'Arrival Confirmed 🎉',
              'Your Safe Arrival Watch has been cleared. Live tracking remains active until you tap "End Journey & Stop Sharing".'
            );
          },
        },
      ]
    );
  }

  function handleEndJourney() {
    if (!activeJourney) return;

    Alert.alert(
      'End Journey & Stop Sharing?',
      'This will permanently revoke the live satellite tracking link. Your emergency contacts will no longer be able to view your location.',
      [
        { text: 'Keep Tracking', style: 'cancel' },
        {
          text: 'End Journey Now',
          style: 'destructive',
          onPress: async () => {
            await stopUnifiedTracking('journey');
            if (activeJourney.watchId) {
              await cancelSafetyWatch(activeJourney.watchId);
            }
            await clearPersistentTimer();
            await clearDeviationMonitorState();
            await endJourney(activeJourney.id);
            dispatchUnsubRef.current?.();
            dispatchUnsubRef.current = null;
            setActiveJourney(null);
            setPlannedRoute(null);
            setDeviationState(createInitialDeviationState());
            setActualTrail([]);
            setJourneyDispatch(null);
            setDeviationDispatch(null);
            setJourneyLimitation(null);
            shareIdRef.current = null;
            Alert.alert('Journey Closed', 'SafeNest has revoked the live tracking link and purged coordinates.');
          },
        },
      ]
    );
  }

  function handleSOSQuickTrigger() {
    Alert.alert(
      '🚨 Trigger Ride Emergency SOS?',
      'This will instantly dispatch emergency distress alerts with your moving vehicle coordinates to 112 and your Safe Circle.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'DISPATCH SOS',
          style: 'destructive',
          onPress: () => {
            router.push({ pathname: '/', params: { trigger: 'sos' } });
          },
        },
      ]
    );
  }

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Header Bar */}
        <View style={styles.topNav}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => {
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace('/');
              }
            }}
            accessible
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="chevron-back" size={16} color={Palette.textPrimary} />
            <Text style={styles.backBtnText}>Back</Text>
          </TouchableOpacity>

          <StatusBadge
            label={activeJourney ? (activeJourney.arrivedSafely ? 'Arrived' : 'Active') : 'Ready'}
            variant={activeJourney ? (activeJourney.arrivedSafely ? 'lime' : 'teal') : 'neutral'}
            pulse={Boolean(activeJourney && !activeJourney.arrivedSafely)}
          />
        </View>

        {/* Clean Heading */}
        <View style={styles.editorialHeader}>
          <Text style={styles.heading}>Journey Mode</Text>
          <Text style={styles.subheading}>
            Share your trip route and live location with trusted contacts.
          </Text>
        </View>

        {/* ACTIVE JOURNEY CONSOLE */}
        {activeJourney ? (
          <View style={styles.activeConsole}>
            {/* Live Status Hero Card */}
            <GlassCard variant={activeJourney.arrivedSafely ? 'default' : 'elevated'} style={styles.activeCard}>
              <View style={styles.activeTopRow}>
                <View style={styles.statusGroup}>
                  <View style={[styles.pulseOrb, activeJourney.arrivedSafely && styles.pulseOrbSafe]} />
                  <Text style={styles.activeTitle}>
                    {activeJourney.arrivedSafely ? 'ARRIVAL CONFIRMED' : 'JOURNEY ACTIVE'}
                  </Text>
                </View>
                <Text style={styles.elapsedText}>{elapsedMinutes}m elapsed</Text>
              </View>

              <Text style={styles.destHeadline}>{activeJourney.destination}</Text>
              <Text style={styles.pickupSubline}>From: {activeJourney.pickup}</Text>
              {journeyLimitation && (
                <Text style={{ color: '#B45309', fontSize: 11, marginTop: 4 }}>{journeyLimitation}</Text>
              )}

              {/* Cab & Driver Info Summary */}
              {(activeJourney.vehiclePlate ||
                activeJourney.vehicleModel ||
                activeJourney.driverName ||
                activeJourney.driverPhone ||
                activeJourney.rideReference) && (
                <View style={styles.vehicleBadgeCard}>
                  <Ionicons name="car" size={16} color={Palette.accentTeal} />
                  <Text style={styles.vehiclePlateText}>
                    {[
                      activeJourney.vehiclePlate,
                      activeJourney.vehicleModel,
                      activeJourney.driverName ? `Driver: ${activeJourney.driverName}` : null,
                      activeJourney.driverPhone,
                      activeJourney.rideReference ? `Ref: ${activeJourney.rideReference}` : null,
                    ]
                      .filter(Boolean)
                      .join(' • ')}
                  </Text>
                </View>
              )}

              {activeJourney.etaTimestamp && (
                <Text style={styles.pickupSubline}>
                  Expected arrival: {new Date(activeJourney.etaTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </Text>
              )}

              <View style={styles.dispatchStatusBox}>
                <Text style={styles.dispatchStatusTitle}>EMERGENCY CONTACTS</Text>
                {filterSelectedContacts(contacts, activeJourney.selectedContactIds).length > 0 ? (
                  filterSelectedContacts(contacts, activeJourney.selectedContactIds).map((c) => {
                    const r = journeyDispatch?.recipients?.[c.id];
                    return (
                      <View key={c.id} style={styles.dispatchStatusRow}>
                        <Text style={styles.dispatchRecipientName}>{c.name} ({c.phone})</Text>
                        {r?.status === 'delivered' ? (
                          <StatusBadge label="Delivered" variant="lime" />
                        ) : null}
                      </View>
                    );
                  })
                ) : (
                  <Text style={styles.dispatchRecipientName}>No contacts selected for this trip.</Text>
                )}
                <TacticalButton
                  label="Send All Details via Manual SMS"
                  variant="secondary"
                  icon={<Ionicons name="chatbubble-ellipses-outline" size={15} color={Palette.textPrimary} />}
                  onPress={() => void dispatchJourneySMS(activeJourney, activeJourney.shareId)}
                  style={{ marginTop: 4, minHeight: 40 }}
                />
              </View>

              {/* Route Deviation Status & Live Escalation Controls */}
              {activeJourney.plannedRoute && activeJourney.plannedRoute.length >= 2 && (
                <View
                  style={[
                    styles.deviationBanner,
                    deviationState.status === 'escalated' || deviationState.status === 'awaiting_confirmation'
                      ? styles.deviationBannerAlert
                      : deviationState.status === 'drifting'
                        ? styles.deviationBannerWarn
                        : styles.deviationBannerSafe,
                  ]}
                >
                  <View style={styles.deviationHeaderRow}>
                    <Ionicons
                      name={
                        deviationState.status === 'escalated'
                          ? 'warning'
                          : deviationState.status === 'awaiting_confirmation'
                            ? 'alert-circle'
                            : 'shield-checkmark'
                      }
                      size={16}
                      color={
                        deviationState.status === 'escalated' || deviationState.status === 'awaiting_confirmation'
                          ? Palette.accentCoral
                          : Palette.accentTeal
                      }
                    />
                    <Text style={styles.deviationBannerTitle}>
                      {deviationState.status === 'escalated'
                        ? `Off planned route (${Math.round(deviationState.distanceMeters)}m)`
                        : deviationState.status === 'awaiting_confirmation'
                          ? `Route check (${deviationCountdown}s to confirm)`
                          : deviationState.status === 'acknowledged_safe'
                            ? `Detour marked safe (${Math.round(deviationState.distanceMeters)}m)`
                            : deviationState.status === 'drifting'
                              ? `Checking GPS (${Math.round(deviationState.distanceMeters)}m offset)`
                              : `On planned route (±${Math.round(deviationState.distanceMeters)}m)`}
                    </Text>
                  </View>

                  {deviationState.status === 'acknowledged_safe' && (
                    <TouchableOpacity
                      onPress={() => void handleRecalculateFromCurrent()}
                      style={styles.recalcLinkBtn}
                    >
                      <Text style={styles.recalcLinkText}>
                        {routeLoading ? 'Recalculating route...' : 'Update route from current location'}
                      </Text>
                    </TouchableOpacity>
                  )}

                  {deviationState.status === 'escalated' && (
                    <View style={styles.escalatedSubBox}>
                      <Text style={styles.escalatedNoteText}>
                        Route deviation logged{deviationDispatch ? ` (${deviationDispatch.overallStatus})` : ''}.
                      </Text>
                      <TouchableOpacity onPress={handleDeviationManualSms} style={styles.manualSmsBtn}>
                        <Text style={styles.manualSmsText}>Send Alert via Device SMS</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              )}

              {/* Map Preview: Planned Route + Actual Trail + Pickup/Destination Pins */}
              <View style={styles.mapWrap}>
                {Platform.OS !== 'web' && MapViewComponent && (currentCoords || activeJourney.pickupCoords) ? (
                  <MapViewComponent
                    style={styles.map}
                    customMapStyle={DarkMapStyle}
                    zoomEnabled={true}
                    scrollEnabled={true}
                    onPress={() => setFullScreenMapVisible(true)}
                    initialRegion={{
                      latitude: (currentCoords || activeJourney.pickupCoords)!.latitude,
                      longitude: (currentCoords || activeJourney.pickupCoords)!.longitude,
                      latitudeDelta: 0.03,
                      longitudeDelta: 0.03,
                    }}
                  >
                    {PolylineComponent && activeJourney.plannedRoute && activeJourney.plannedRoute.length >= 2 && (
                      <PolylineComponent
                        coordinates={activeJourney.plannedRoute}
                        strokeColor={Palette.accentTeal}
                        strokeWidth={4}
                        lineDashPattern={[8, 4]}
                      />
                    )}
                    {PolylineComponent && actualTrail.length >= 2 && (
                      <PolylineComponent
                        coordinates={actualTrail}
                        strokeColor={
                          deviationState.status === 'escalated' || deviationState.status === 'awaiting_confirmation'
                            ? Palette.accentCoral
                            : Palette.accentPeachDark
                        }
                        strokeWidth={4}
                      />
                    )}
                    {MarkerComponent && activeJourney.pickupCoords && (
                      <MarkerComponent
                        coordinate={activeJourney.pickupCoords}
                        title="Pickup"
                        description={activeJourney.pickup}
                        pinColor="green"
                      />
                    )}
                    {MarkerComponent && activeJourney.destinationCoords && (
                      <MarkerComponent
                        coordinate={activeJourney.destinationCoords}
                        title="Destination"
                        description={activeJourney.destination}
                        pinColor="red"
                      />
                    )}
                    {CircleComponent && currentCoords && (
                      <CircleComponent
                        center={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                        radius={Math.max(20, currentCoords.accuracy || 25)}
                        fillColor="rgba(13, 148, 136, 0.2)"
                        strokeColor="rgba(13, 148, 136, 0.6)"
                        strokeWidth={2}
                      />
                    )}
                    {MarkerComponent && currentCoords && (
                      <MarkerComponent
                        coordinate={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                        title="Current GPS Location"
                        description={`Updated: ${lastUpdatedLabel}`}
                      />
                    )}
                  </MapViewComponent>
                ) : (
                  <TouchableOpacity
                    style={styles.radarBox}
                    onPress={() => setFullScreenMapVisible(true)}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="navigate" size={24} color={Palette.accentTeal} />
                    <Text style={styles.radarText}>Live Location Active</Text>
                    {currentCoords && (
                      <Text style={styles.radarCoords}>
                        {currentCoords.latitude.toFixed(5)}, {currentCoords.longitude.toFixed(5)}
                      </Text>
                    )}
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={styles.expandMapOverlayBtn}
                  onPress={() => setFullScreenMapVisible(true)}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel="Open full-screen map"
                >
                  <Ionicons name="expand-outline" size={14} color="#FFFFFF" />
                  <Text style={styles.expandMapOverlayText}>Full Screen</Text>
                </TouchableOpacity>
              </View>

              {/* Map Metrics Row */}
              <View style={styles.mapMetricsGrid}>
                <View style={styles.mapMetricBox}>
                  <Text style={styles.mapMetricLabel}>ACCURACY</Text>
                  <Text style={styles.mapMetricVal}>
                    {currentCoords?.accuracy ? `±${Math.round(currentCoords.accuracy)} m` : '—'}
                  </Text>
                </View>
                <View style={styles.mapMetricBox}>
                  <Text style={styles.mapMetricLabel}>LAST UPDATE</Text>
                  <Text style={styles.mapMetricVal}>{lastUpdatedLabel}</Text>
                </View>
                {activeJourney.routeDistanceMeters ? (
                  <View style={styles.mapMetricBox}>
                    <Text style={styles.mapMetricLabel}>ROUTE</Text>
                    <Text style={styles.mapMetricVal}>
                      {formatDistanceMeters(activeJourney.routeDistanceMeters)} •{' '}
                      {formatDurationSeconds(activeJourney.routeDurationSeconds || 0)}
                    </Text>
                  </View>
                ) : null}
              </View>

              {/* Safe Arrival & SOS Action Stack */}
              {!activeJourney.arrivedSafely ? (
                <TacticalButton
                  label="I Have Arrived Safely"
                  variant="primary"
                  icon={<Ionicons name="shield-checkmark" size={16} color="#FFFFFF" />}
                  onPress={handleConfirmSafeArrival}
                  style={styles.safeArrivalBtn}
                />
              ) : (
                <View style={styles.arrivedBanner}>
                  <Ionicons name="checkmark-circle" size={18} color={Palette.accentLime} />
                  <Text style={styles.arrivedBannerText}>Arrival Confirmed • Contacts Notified</Text>
                </View>
              )}

              <View style={styles.activeBtnRow}>
                <TacticalButton
                  label="Trigger SOS"
                  variant="coral"
                  icon={<Ionicons name="flash" size={14} color="#FFFFFF" />}
                  onPress={handleSOSQuickTrigger}
                  style={styles.rideSosBtn}
                />
                <TacticalButton
                  label="Share Link"
                  variant="secondary"
                  icon={<Ionicons name="share-social-outline" size={14} color={Palette.textPrimary} />}
                  onPress={() => {
                    const url = `https://safenest-98008.firebaseapp.com/track?id=${activeJourney.shareId}`;
                    void Share.share({ message: `Track my live SafeNest journey: ${url}` });
                  }}
                  style={styles.shareBtn}
                />
              </View>

              <TacticalButton
                label="End Journey & Stop Sharing"
                variant="ghost"
                onPress={handleEndJourney}
                style={styles.endJourneyBtn}
              />
            </GlassCard>
          </View>
        ) : (
          /* JOURNEY CONFIGURATION FORM */
          <View style={styles.formContainer}>
            {/* Quick Type Selection */}
            <View style={styles.presetSection}>
              <Text style={styles.sectionLabel}>TRIP TYPE</Text>
              <View style={styles.typePillRow}>
                {['Cab Ride', 'Auto Rickshaw', 'Solo Walk', 'Public Transit'].map((t) => (
                  <TouchableOpacity
                    key={t}
                    style={[styles.typePill, journeyType.includes(t) && styles.typePillActive]}
                    onPress={() => setJourneyType(t)}
                    activeOpacity={0.8}
                  >
                    <Text style={[styles.typePillText, journeyType.includes(t) && styles.typePillTextActive]}>
                      {t}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>

            {/* Pickup (Current GPS Location) & Destination Search Card */}
            <GlassCard variant="elevated" style={styles.formCard}>
              <Text style={styles.formCardTitle}>ROUTE & TIMING</Text>

              {/* 1. Current GPS Location Bar (Top) */}
              <View style={styles.inputWrapper}>
                <Ionicons name="radio-button-on" size={16} color={Palette.accentTeal} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Current GPS Location"
                  placeholderTextColor={Palette.textMuted}
                  value={pickup}
                  onChangeText={(txt) => {
                    setPickup(txt);
                    setPlannedRoute(null);
                  }}
                />
                <TouchableOpacity
                  onPress={() => void handleRefreshPickupGps()}
                  style={styles.gpsInlineBtn}
                  disabled={pickupGpsLoading}
                >
                  {pickupGpsLoading ? (
                    <ActivityIndicator size="small" color={Palette.accentTeal} />
                  ) : (
                    <>
                      <Ionicons name="locate" size={14} color={Palette.accentTeal} />
                      <Text style={styles.gpsInlineText}>GPS</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>

              {pickupLocationError && (
                <View style={styles.searchFeedbackRow}>
                  <Text style={styles.routeErrorText}>{pickupLocationError}</Text>
                  <TouchableOpacity onPress={() => void openAppLocationSettings()} style={styles.retryChip}>
                    <Text style={styles.retryChipText}>Settings</Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* 2. Destination Search Bar Immediately Below Pickup */}
              <View style={styles.inputWrapper}>
                <Ionicons name="search" size={16} color={Palette.accentCoral} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Search destination (place, area, address)"
                  placeholderTextColor={Palette.textMuted}
                  value={destination}
                  onChangeText={handleDestinationChange}
                />
                {destination.length > 0 && (
                  <TouchableOpacity
                    onPress={() => {
                      setDestination('');
                      setSelectedDestinationPlace(null);
                      setDestSuggestions([]);
                      setDestSearchError(null);
                      setDestNoResults(false);
                      setPlannedRoute(null);
                    }}
                    style={styles.clearInputBtn}
                    accessibilityLabel="Clear destination"
                  >
                    <Ionicons name="close-circle" size={16} color={Palette.textMuted} />
                  </TouchableOpacity>
                )}
              </View>

              {/* Real Autocomplete Loading / Results / Errors */}
              {destSearchLoading && (
                <View style={styles.autocompleteStatusRow}>
                  <ActivityIndicator size="small" color={Palette.accentTeal} />
                  <Text style={styles.autocompleteStatusText}>Searching places...</Text>
                </View>
              )}

              {destSearchError && !destSearchLoading && (
                <View style={styles.autocompleteErrorBox}>
                  <Text style={styles.routeErrorText}>{destSearchError}</Text>
                  <TouchableOpacity
                    onPress={() => setDestSearchNonce((n) => n + 1)}
                    style={styles.retryChip}
                  >
                    <Text style={styles.retryChipText}>Retry</Text>
                  </TouchableOpacity>
                </View>
              )}

              {destNoResults && !destSearchLoading && !destSearchError && (
                <Text style={styles.autocompleteEmptyText}>
                  No matching places found. Try a broader area, landmark, or &quot;lat, lng&quot;.
                </Text>
              )}

              {destSuggestions.length > 0 && (
                <View style={styles.suggestionsList}>
                  {destSuggestions.map((item, idx) => (
                    <TouchableOpacity
                      key={`${item.source}_${item.latitude}_${item.longitude}_${idx}`}
                      style={styles.suggestionItem}
                      onPress={() => handleSelectDestinationSuggestion(item)}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="location-outline" size={16} color={Palette.accentCoral} style={styles.suggestionIcon} />
                      <View style={styles.suggestionTextCol}>
                        <Text style={styles.suggestionPrimary} numberOfLines={1}>
                          {item.name || item.label}
                        </Text>
                        <Text style={styles.suggestionSecondary} numberOfLines={2}>
                          {item.area ? `${item.area} · ${item.address || item.label}` : item.address || item.label}
                        </Text>
                      </View>
                      <Ionicons name="arrow-forward" size={14} color={Palette.textMuted} />
                    </TouchableOpacity>
                  ))}
                </View>
              )}

              <TacticalButton
                label={routeLoading ? 'Calculating Route...' : 'Calculate Route'}
                variant="secondary"
                icon={<Ionicons name="map-outline" size={16} color={Palette.textPrimary} />}
                onPress={() => void resolveRouteForInputs(false)}
                disabled={routeLoading}
                style={styles.calcRouteBtn}
              />

              {routeError && (
                <Text style={styles.routeErrorText}>{routeError}</Text>
              )}

              {(plannedRoute || currentCoords || selectedDestinationPlace) && (
                <View style={styles.routePreviewBox}>
                  {plannedRoute && (
                    <>
                      <View style={styles.routePreviewStats}>
                        <View style={styles.routeStatCol}>
                          <Text style={styles.mapMetricLabel}>DISTANCE</Text>
                          <Text style={styles.mapMetricVal}>
                            {formatDistanceMeters(plannedRoute.distanceMeters)}
                          </Text>
                        </View>
                        <View style={styles.routeStatCol}>
                          <Text style={styles.mapMetricLabel}>EST. TIME</Text>
                          <Text style={styles.mapMetricVal}>
                            {formatDurationSeconds(plannedRoute.durationSeconds)}
                          </Text>
                        </View>
                      </View>
                      <Text style={styles.routeSummaryText} numberOfLines={2}>
                        {plannedRoute.pickup.label} → {plannedRoute.destination.label}
                      </Text>
                    </>
                  )}
                  <View style={styles.previewMapWrap}>
                    {Platform.OS !== 'web' && MapViewComponent && (plannedRoute || currentCoords || selectedDestinationPlace) ? (
                      <MapViewComponent
                        style={styles.map}
                        customMapStyle={DarkMapStyle}
                        zoomEnabled={true}
                        scrollEnabled={true}
                        onPress={() => setFullScreenMapVisible(true)}
                        region={
                          plannedRoute
                            ? {
                                latitude: (plannedRoute.pickup.latitude + plannedRoute.destination.latitude) / 2,
                                longitude: (plannedRoute.pickup.longitude + plannedRoute.destination.longitude) / 2,
                                latitudeDelta: Math.max(
                                  0.015,
                                  Math.abs(plannedRoute.pickup.latitude - plannedRoute.destination.latitude) * 1.6
                                ),
                                longitudeDelta: Math.max(
                                  0.015,
                                  Math.abs(plannedRoute.pickup.longitude - plannedRoute.destination.longitude) * 1.6
                                ),
                              }
                            : {
                                latitude: (selectedDestinationPlace || currentCoords)!.latitude,
                                longitude: (selectedDestinationPlace || currentCoords)!.longitude,
                                latitudeDelta: 0.025,
                                longitudeDelta: 0.025,
                              }
                        }
                      >
                        {PolylineComponent && plannedRoute && (
                          <PolylineComponent
                            coordinates={plannedRoute.polyline}
                            strokeColor={Palette.accentTeal}
                            strokeWidth={4}
                          />
                        )}
                        {MarkerComponent && (plannedRoute?.pickup || currentCoords) && (
                          <MarkerComponent
                            coordinate={plannedRoute ? plannedRoute.pickup : currentCoords!}
                            title="Your Location"
                            pinColor="green"
                          />
                        )}
                        {MarkerComponent && (plannedRoute?.destination || selectedDestinationPlace) && (
                          <MarkerComponent
                            coordinate={plannedRoute ? plannedRoute.destination : selectedDestinationPlace!}
                            title={selectedDestinationPlace?.name || 'Destination'}
                            pinColor="red"
                          />
                        )}
                      </MapViewComponent>
                    ) : (
                      <TouchableOpacity
                        style={styles.radarBox}
                        onPress={() => setFullScreenMapVisible(true)}
                        activeOpacity={0.85}
                      >
                        <Ionicons name="map-outline" size={22} color={Palette.accentTeal} />
                        <Text style={styles.radarText}>Tap to open map view</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={styles.expandMapOverlayBtn}
                      onPress={() => setFullScreenMapVisible(true)}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityLabel="Open full-screen map"
                    >
                      <Ionicons name="expand-outline" size={14} color="#FFFFFF" />
                      <Text style={styles.expandMapOverlayText}>Full Screen</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              {/* Duration Presets */}
              <Text style={styles.durationLabel}>EXPECTED DURATION</Text>
              <View style={styles.durationRow}>
                {DURATION_PRESETS.map((m) => (
                  <TouchableOpacity
                    key={m}
                    style={[styles.durationChip, durationMinutes === m && styles.durationChipActive]}
                    onPress={() => setDurationMinutes(m)}
                  >
                    <Text
                      style={[
                        styles.durationChipText,
                        durationMinutes === m && styles.durationChipTextActive,
                      ]}
                    >
                      {m} min
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Route Check Window */}
              <Text style={styles.durationLabel}>ROUTE DEVIATION CHECK-IN</Text>
              <View style={styles.durationRow}>
                {CONFIRMATION_PRESETS.map((secs) => (
                  <TouchableOpacity
                    key={secs}
                    style={[
                      styles.durationChip,
                      confirmationSeconds === secs && styles.durationChipActive,
                    ]}
                    onPress={() => setConfirmationSeconds(secs)}
                  >
                    <Text
                      style={[
                        styles.durationChipText,
                        confirmationSeconds === secs && styles.durationChipTextActive,
                      ]}
                    >
                      {secs}s
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </GlassCard>

            {/* Vehicle & Driver Details Card */}
            <GlassCard variant="default" style={styles.formCard}>
              <Text style={styles.formCardTitle}>RIDE DETAILS (OPTIONAL)</Text>

              <View style={styles.inputWrapper}>
                <Ionicons name="barcode-outline" size={16} color={Palette.accentTeal} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="License plate (e.g. KA-01-AB-1234)"
                  placeholderTextColor={Palette.textMuted}
                  value={vehiclePlate}
                  onChangeText={setVehiclePlate}
                  autoCapitalize="characters"
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="person-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Driver name"
                  placeholderTextColor={Palette.textMuted}
                  value={driverName}
                  onChangeText={setDriverName}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="call-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Driver phone"
                  placeholderTextColor={Palette.textMuted}
                  keyboardType="phone-pad"
                  value={driverPhone}
                  onChangeText={setDriverPhone}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="car-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Vehicle model / color"
                  placeholderTextColor={Palette.textMuted}
                  value={vehicleModel}
                  onChangeText={setVehicleModel}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="document-text-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Booking reference"
                  placeholderTextColor={Palette.textMuted}
                  value={rideReference}
                  onChangeText={setRideReference}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="chatbox-ellipses-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Notes"
                  placeholderTextColor={Palette.textMuted}
                  value={notes}
                  onChangeText={setNotes}
                />
              </View>
            </GlassCard>

            {/* Select Emergency Contacts */}
            <GlassCard variant="default" style={styles.formCard}>
              <Text style={styles.formCardTitle}>NOTIFY CONTACTS</Text>
              {contacts.length > 0 ? (
                <View style={styles.contactChipList}>
                  {contacts.map((c) => {
                    const isSelected = selectedContactIds.includes(c.id);
                    return (
                      <TouchableOpacity
                        key={c.id}
                        style={[styles.contactChip, isSelected && styles.contactChipSelected]}
                        onPress={() => toggleSelectedContact(c.id)}
                        activeOpacity={0.8}
                      >
                        <Ionicons
                          name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                          size={15}
                          color={isSelected ? Palette.accentLime : Palette.textMuted}
                        />
                        <Text style={[styles.contactChipText, isSelected && styles.contactChipTextSelected]}>
                          {c.name} ({c.phone})
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : (
                <TouchableOpacity onPress={() => router.push('/contacts')}>
                  <Text style={styles.noContactsLink}>
                    No contacts saved yet. Tap to add Safe Circle contacts.
                  </Text>
                </TouchableOpacity>
              )}
            </GlassCard>

            {/* Engage Button */}
            <TacticalButton
              label={starting ? 'Starting Journey...' : 'Review & Start Journey'}
              variant="primary"
              icon={<Ionicons name="navigate" size={16} color="#FFFFFF" />}
              onPress={() => void handleStartJourney()}
              loading={starting}
              style={styles.startBtn}
            />
          </View>
        )}
      </ScrollView>

      {/* Route Deviation Safety Confirmation Modal */}
      <Modal
        visible={Boolean(activeJourney && deviationState.status === 'awaiting_confirmation')}
        transparent={true}
        animationType="fade"
      >
        <View style={styles.reviewBackdrop}>
          <View style={styles.reviewCard}>
            <Text style={[styles.reviewKicker, { color: Palette.accentCoral }]}>
              ROUTE DEVIATION DETECTED
            </Text>
            <Text style={styles.reviewTitle}>Are you safe?</Text>
            <Text style={styles.deviationModalBody}>
              You moved approximately {Math.round(deviationState.distanceMeters)}m off your planned route. Confirm within{' '}
              {deviationCountdown}s or SafeNest will log an emergency deviation escalation and prepare contact alerts.
            </Text>
            <TacticalButton
              label="Yes, I Am Safe (Intentional Detour)"
              variant="primary"
              onPress={() => void handleAcknowledgeDeviationSafe()}
            />
            <TacticalButton
              label="No — Send Deviation Alert Now"
              variant="coral"
              onPress={() => void handleEscalateDeviation()}
            />
          </View>
        </View>
      </Modal>

      {/* Pre-Share Complete Summary & Explicit Consent Modal */}
      <Modal
        visible={reviewModalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setReviewModalVisible(false)}
      >
        <View style={styles.reviewBackdrop}>
          <View style={styles.reviewCard}>
            <Text style={styles.reviewKicker}>PRE-SHARE REVIEW & CONSENT</Text>
            <Text style={styles.reviewTitle}>Verify Journey Details</Text>

            <View style={styles.reviewRows}>
              <Text style={styles.reviewRow}>Trip: {journeyType}</Text>
              <Text style={styles.reviewRow}>Pickup: {pickup.trim() || 'Current Location'}</Text>
              <Text style={styles.reviewRow}>Destination: {destination.trim()}</Text>
              <Text style={styles.reviewRow}>Arrival Window: {durationMinutes} min</Text>
              {vehiclePlate ? <Text style={styles.reviewRow}>Vehicle Plate: {vehiclePlate.toUpperCase()}</Text> : null}
              {vehicleModel ? <Text style={styles.reviewRow}>Vehicle Model: {vehicleModel}</Text> : null}
              {driverName ? <Text style={styles.reviewRow}>Driver: {driverName} {driverPhone}</Text> : null}
              {rideReference ? <Text style={styles.reviewRow}>Booking Ref: {rideReference}</Text> : null}
              {notes ? <Text style={styles.reviewRow}>Notes: {notes}</Text> : null}
              <Text style={styles.reviewRow}>
                Recipients: {filterSelectedContacts(contacts, selectedContactIds).map((c) => c.name).join(', ') || 'None selected'}
              </Text>
            </View>

            <TouchableOpacity
              style={styles.consentRow}
              onPress={() => setConsentAccepted((prev) => !prev)}
              activeOpacity={0.8}
            >
              <Ionicons
                name={consentAccepted ? 'checkbox' : 'square-outline'}
                size={20}
                color={consentAccepted ? Palette.accentLime : Palette.textSecondary}
              />
              <Text style={styles.consentText}>
                I explicitly consent to share my live GPS location and complete cab/journey details until I manually tap Stop Sharing, and to escalate if I miss my safe arrival check-in.
              </Text>
            </TouchableOpacity>

            <View style={styles.reviewBtnRow}>
              <TacticalButton
                label="Edit"
                variant="secondary"
                onPress={() => setReviewModalVisible(false)}
                style={{ flex: 1 }}
              />
              <TacticalButton
                label="Consent & Share"
                variant="primary"
                onPress={() => void executeStartJourney()}
                style={{ flex: 1.4 }}
              />
            </View>
          </View>
        </View>
      </Modal>
      {/* Full-Screen Interactive Journey Map Modal */}
      <Modal
        visible={fullScreenMapVisible}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setFullScreenMapVisible(false)}
      >
        <View style={styles.fullMapContainer}>
          {Platform.OS !== 'web' && MapViewComponent && (
            activeJourney?.destinationCoords ||
            plannedRoute ||
            selectedDestinationPlace ||
            currentCoords
          ) ? (
            <MapViewComponent
              ref={fullMapRef}
              style={styles.fullMapView}
              customMapStyle={DarkMapStyle}
              zoomEnabled={true}
              scrollEnabled={true}
              rotateEnabled={true}
              pitchEnabled={true}
              showsUserLocation={true}
              showsCompass={true}
              initialRegion={(() => {
                const origin = activeJourney?.pickupCoords || currentCoords || plannedRoute?.pickup;
                const dest =
                  activeJourney?.destinationCoords ||
                  plannedRoute?.destination ||
                  selectedDestinationPlace;
                if (origin && dest) {
                  return {
                    latitude: (origin.latitude + dest.latitude) / 2,
                    longitude: (origin.longitude + dest.longitude) / 2,
                    latitudeDelta: Math.max(0.02, Math.abs(origin.latitude - dest.latitude) * 1.7),
                    longitudeDelta: Math.max(0.02, Math.abs(origin.longitude - dest.longitude) * 1.7),
                  };
                }
                const anchor = dest || origin || { latitude: 12.9716, longitude: 77.5946 };
                return {
                  latitude: anchor.latitude,
                  longitude: anchor.longitude,
                  latitudeDelta: 0.025,
                  longitudeDelta: 0.025,
                };
              })()}
            >
              {PolylineComponent && (activeJourney?.plannedRoute || plannedRoute?.polyline) && (
                <PolylineComponent
                  coordinates={(activeJourney?.plannedRoute || plannedRoute?.polyline)!}
                  strokeColor={Palette.accentTeal}
                  strokeWidth={4}
                />
              )}
              {PolylineComponent && activeJourney && actualTrail.length >= 2 && (
                <PolylineComponent
                  coordinates={actualTrail}
                  strokeColor={Palette.accentPeachDark}
                  strokeWidth={4}
                />
              )}
              {MarkerComponent && (activeJourney?.pickupCoords || plannedRoute?.pickup) && (
                <MarkerComponent
                  coordinate={(activeJourney?.pickupCoords || plannedRoute?.pickup)!}
                  title="Pickup"
                  description={activeJourney?.pickup || plannedRoute?.pickup.label || 'Start'}
                  pinColor="green"
                />
              )}
              {MarkerComponent && (activeJourney?.destinationCoords || plannedRoute?.destination || selectedDestinationPlace) && (
                <MarkerComponent
                  coordinate={(activeJourney?.destinationCoords || plannedRoute?.destination || selectedDestinationPlace)!}
                  title="Selected Destination"
                  description={
                    activeJourney?.destination ||
                    plannedRoute?.destination.label ||
                    selectedDestinationPlace?.label ||
                    destination
                  }
                  pinColor="red"
                />
              )}
              {CircleComponent && currentCoords && (
                <CircleComponent
                  center={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                  radius={Math.max(20, currentCoords.accuracy || 25)}
                  fillColor="rgba(13, 148, 136, 0.18)"
                  strokeColor="rgba(13, 148, 136, 0.65)"
                  strokeWidth={2}
                />
              )}
              {MarkerComponent && currentCoords && (
                <MarkerComponent
                  coordinate={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                  title="Current GPS Position"
                  description={`Updated: ${lastUpdatedLabel}`}
                />
              )}
            </MapViewComponent>
          ) : (
            <View style={styles.radarBox}>
              <Ionicons name="map-outline" size={32} color={Palette.accentTeal} />
              <Text style={styles.radarText}>Interactive Map Ready</Text>
              {currentCoords && (
                <Text style={styles.radarCoords}>
                  GPS: {currentCoords.latitude.toFixed(5)}, {currentCoords.longitude.toFixed(5)}
                </Text>
              )}
              {(selectedDestinationPlace || plannedRoute?.destination || activeJourney?.destination) && (
                <Text style={styles.radarCoords}>
                  Destination: {activeJourney?.destination || plannedRoute?.destination.label || selectedDestinationPlace?.label}
                </Text>
              )}
            </View>
          )}

          {/* Top Floating Close / Back Header */}
          <View style={styles.fullMapTopBar}>
            <TouchableOpacity
              style={styles.fullMapCloseBtn}
              onPress={() => setFullScreenMapVisible(false)}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel="Close full-screen map"
            >
              <Ionicons name="chevron-back" size={18} color={Palette.textPrimary} />
              <Text style={styles.fullMapCloseText}>Back to Journey</Text>
            </TouchableOpacity>

            {(activeJourney?.routeDistanceMeters || plannedRoute?.distanceMeters) ? (
              <View style={styles.fullMapStatPill}>
                <Text style={styles.fullMapStatText}>
                  {formatDistanceMeters((activeJourney?.routeDistanceMeters || plannedRoute?.distanceMeters)!)} ·{' '}
                  {formatDurationSeconds((activeJourney?.routeDurationSeconds || plannedRoute?.durationSeconds || 0)!)}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Bottom Sheet Preserving Selected Destination & Recenter */}
          <View style={styles.fullMapBottomSheet}>
            <Text style={styles.fullMapDestLabel}>DESTINATION</Text>
            <Text style={styles.fullMapDestValue} numberOfLines={2}>
              {activeJourney?.destination ||
                plannedRoute?.destination.label ||
                selectedDestinationPlace?.label ||
                destination.trim() ||
                'No destination selected yet'}
            </Text>

            <View style={styles.fullMapActionsRow}>
              {currentCoords && Platform.OS !== 'web' && (
                <TouchableOpacity
                  style={styles.fullMapRecenterBtn}
                  onPress={() => {
                    fullMapRef.current?.animateToRegion(
                      {
                        latitude: currentCoords.latitude,
                        longitude: currentCoords.longitude,
                        latitudeDelta: 0.015,
                        longitudeDelta: 0.015,
                      },
                      350
                    );
                  }}
                  activeOpacity={0.85}
                >
                  <Ionicons name="locate" size={16} color={Palette.accentTeal} />
                  <Text style={styles.fullMapRecenterText}>Recenter GPS</Text>
                </TouchableOpacity>
              )}

              <TacticalButton
                label="Done"
                variant="primary"
                onPress={() => setFullScreenMapVisible(false)}
                style={{ flex: 1, minHeight: 42 }}
              />
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
  },
  dispatchStatusBox: {
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: Spacing.two,
    marginBottom: Spacing.three,
    gap: 6,
  },
  dispatchStatusTitle: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    color: Palette.textMuted,
  },
  dispatchStatusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  dispatchRecipientName: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  manualSmsBtn: {
    marginTop: 4,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.accentPeachSoft,
    alignSelf: 'flex-start',
  },
  manualSmsText: {
    color: Palette.accentPeachDark,
    fontSize: 11,
    fontWeight: '700',
  },
  contactChipList: {
    gap: 8,
  },
  contactChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  contactChipSelected: {
    backgroundColor: Palette.accentLimeSoft,
    borderColor: Palette.borderHighlight,
  },
  contactChipText: {
    color: Palette.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  contactChipTextSelected: {
    color: Palette.textPrimary,
    fontWeight: '700',
  },
  noContactsLink: {
    color: Palette.accentPeachDark,
    fontSize: 12,
    fontWeight: '700',
  },
  reviewBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(25, 28, 33, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.four,
  },
  reviewCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: Palette.bgPrimary,
    borderRadius: Radius.xl,
    padding: Spacing.four,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    gap: 12,
  },
  reviewKicker: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.5,
    color: Palette.accentTeal,
  },
  reviewTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: Palette.textPrimary,
  },
  reviewRows: {
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    padding: Spacing.three,
    gap: 4,
  },
  reviewRow: {
    color: Palette.textPrimary,
    fontSize: 12,
    lineHeight: 18,
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  consentText: {
    flex: 1,
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  reviewBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: Spacing.four,
    paddingTop: Platform.select({ ios: 60, android: 45 }) ?? 45,
    paddingBottom: 110,
  },
  topNav: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.three,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  backBtnText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  brandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(25, 28, 33, 0.04)',
    borderWidth: 1,
    borderColor: 'rgba(25, 28, 33, 0.08)',
  },
  brandDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: Palette.accentLime,
  },
  brandText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  editorialHeader: {
    marginBottom: Spacing.four,
  },
  kicker: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
    marginBottom: 4,
  },
  heading: {
    color: Palette.textPrimary,
    fontSize: 32,
    fontWeight: '800',
    lineHeight: 38,
    letterSpacing: -0.8,
    marginBottom: 8,
  },
  subheading: {
    color: Palette.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },

  // Active Console
  activeConsole: {
    gap: 12,
  },
  activeCard: {
    padding: Spacing.four,
  },
  activeTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.two,
  },
  statusGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pulseOrb: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.accentTeal,
  },
  pulseOrbSafe: {
    backgroundColor: Palette.accentLime,
  },
  activeTitle: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
  },
  elapsedText: {
    color: Palette.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  destHeadline: {
    color: Palette.textPrimary,
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 2,
  },
  pickupSubline: {
    color: Palette.textSecondary,
    fontSize: 13,
    marginBottom: Spacing.three,
  },
  vehicleBadgeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    marginBottom: Spacing.three,
  },
  vehiclePlateText: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  vehicleModelText: {
    color: Palette.textSecondary,
    fontSize: 12,
  },
  driverNameText: {
    color: Palette.textMuted,
    fontSize: 12,
  },
  mapWrap: {
    height: 190,
    borderRadius: Radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    marginBottom: Spacing.three,
    backgroundColor: Palette.bgSecondary,
    position: 'relative',
  },
  map: {
    width: '100%',
    height: '100%',
  },
  radarBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  radarText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  radarCoords: {
    color: Palette.textMuted,
    fontSize: 11,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  safeArrivalBtn: {
    marginBottom: 10,
    minHeight: 46,
  },
  arrivedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    borderRadius: Radius.md,
    backgroundColor: Palette.accentLimeSoft,
    borderWidth: 1,
    borderColor: Palette.accentLime,
    marginBottom: 10,
  },
  arrivedBannerText: {
    color: Palette.accentLimeDark,
    fontSize: 13,
    fontWeight: '700',
  },
  activeBtnRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 8,
  },
  rideSosBtn: {
    flex: 1,
    minHeight: 44,
  },
  shareBtn: {
    flex: 1,
    minHeight: 44,
  },
  endJourneyBtn: {
    marginTop: 4,
    minHeight: 40,
  },

  // Form Container
  formContainer: {
    gap: Spacing.three,
  },
  presetSection: {
    marginBottom: 4,
  },
  sectionLabel: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  typePillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  typePill: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  typePillActive: {
    backgroundColor: Palette.accentTealSoft,
    borderColor: Palette.accentTeal,
  },
  typePillText: {
    color: Palette.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  typePillTextActive: {
    color: Palette.accentTealDark,
    fontWeight: '700',
  },
  formCard: {
    padding: Spacing.three,
  },
  formCardTitle: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  formCardDesc: {
    color: Palette.textMuted,
    fontSize: 12,
    lineHeight: 16,
    marginBottom: 10,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  inputIcon: {
    marginRight: 8,
  },
  input: {
    flex: 1,
    color: Palette.textPrimary,
    paddingVertical: 12,
    fontSize: 13,
  },
  durationLabel: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginTop: 4,
    marginBottom: 6,
  },
  durationRow: {
    flexDirection: 'row',
    gap: 8,
  },
  durationChip: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    alignItems: 'center',
  },
  durationChipActive: {
    borderColor: Palette.accentLime,
    backgroundColor: Palette.accentLimeSoft,
  },
  durationChipText: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  durationChipTextActive: {
    color: Palette.accentLimeDark,
  },
  startBtn: {
    marginTop: 6,
    minHeight: 48,
  },
  deviationModalBody: {
    color: Palette.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  deviationBanner: {
    borderRadius: Radius.md,
    borderWidth: 1,
    padding: Spacing.two,
    marginBottom: Spacing.three,
    gap: 6,
  },
  deviationBannerSafe: {
    backgroundColor: 'rgba(13, 148, 136, 0.08)',
    borderColor: 'rgba(13, 148, 136, 0.25)',
  },
  deviationBannerWarn: {
    backgroundColor: Palette.accentPeachSoft,
    borderColor: Palette.accentPeachDark,
  },
  deviationBannerAlert: {
    backgroundColor: Palette.accentCoralSoft,
    borderColor: Palette.borderCoral,
  },
  deviationHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  deviationBannerTitle: {
    flex: 1,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    color: Palette.textPrimary,
  },
  recalcLinkBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgElevated,
  },
  recalcLinkText: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '700',
  },
  escalatedSubBox: {
    gap: 4,
    marginTop: 2,
  },
  escalatedNoteText: {
    color: Palette.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  mapMetricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: Spacing.three,
  },
  mapMetricBox: {
    flex: 1,
    minWidth: 100,
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: 8,
    gap: 2,
  },
  mapMetricLabel: {
    color: Palette.textMuted,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.9,
  },
  mapMetricVal: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  gpsInlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: Radius.sm,
    backgroundColor: 'rgba(13, 148, 136, 0.12)',
  },
  gpsInlineText: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '800',
  },
  calcRouteBtn: {
    minHeight: 42,
    marginBottom: 8,
  },
  routeErrorText: {
    color: Palette.accentCoral,
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 8,
  },
  routePreviewBox: {
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: Spacing.two,
    marginBottom: 10,
    gap: 8,
  },
  routePreviewStats: {
    flexDirection: 'row',
    gap: 10,
  },
  routeStatCol: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
    borderRadius: Radius.sm,
    padding: 8,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  routeSummaryText: {
    color: Palette.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  previewMapWrap: {
    width: '100%',
    height: 185,
    borderRadius: Radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    backgroundColor: Palette.bgPrimary,
    position: 'relative',
  },
  expandMapOverlayBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(25, 28, 33, 0.85)',
  },
  expandMapOverlayText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  clearInputBtn: {
    paddingLeft: 8,
    paddingVertical: 4,
  },
  searchFeedbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  autocompleteStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    marginBottom: 6,
  },
  autocompleteStatusText: {
    color: Palette.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  autocompleteErrorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 8,
  },
  autocompleteEmptyText: {
    color: Palette.textMuted,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 8,
  },
  retryChip: {
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  retryChipText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  suggestionsList: {
    backgroundColor: Palette.bgPrimary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    marginBottom: 10,
    overflow: 'hidden',
  },
  suggestionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: Palette.borderSubtle,
  },
  suggestionIcon: {
    marginTop: 1,
  },
  suggestionTextCol: {
    flex: 1,
    gap: 2,
  },
  suggestionPrimary: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  suggestionSecondary: {
    color: Palette.textSecondary,
    fontSize: 11,
    lineHeight: 15,
  },
  fullMapContainer: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
  },
  fullMapView: {
    flex: 1,
  },
  fullMapTopBar: {
    position: 'absolute',
    top: Platform.select({ ios: 54, android: 36 }) ?? 36,
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  fullMapCloseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgPrimary,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 4,
  },
  fullMapCloseText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  fullMapStatPill: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: 'rgba(25, 28, 33, 0.88)',
  },
  fullMapStatText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  fullMapBottomSheet: {
    position: 'absolute',
    bottom: Platform.select({ ios: 30, android: 18 }) ?? 18,
    left: 16,
    right: 16,
    backgroundColor: Palette.bgPrimary,
    borderRadius: Radius.xl,
    padding: Spacing.three,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 10,
    elevation: 6,
    gap: 8,
  },
  fullMapDestLabel: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  fullMapDestValue: {
    color: Palette.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 19,
  },
  fullMapActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
  },
  fullMapRecenterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  fullMapRecenterText: {
    color: Palette.accentTeal,
    fontSize: 12,
    fontWeight: '700',
  },
});
