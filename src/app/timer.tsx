import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  KeyboardAvoidingView,
  Linking,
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

import { Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { SafeNestBrandBadge } from '@/components/ui/safenest-brand';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import { auth } from '@/lib/firebase';
import {
  acquireRealCurrentPosition,
  startUnifiedTracking,
  stopUnifiedTracking,
} from '@/lib/location-tracking';
import {
  AlertDispatchRecord,
  JourneyPublicInfo,
  JourneySession,
  SafetyWatchRecord,
  TrustedContact,
  buildEmergencyAlertMessage,
  buildManualSmsUri,
  buildTrackingUrl,
  cancelSafetyWatch,
  clearPersistentTimer,
  dispatchEmergencyAlert,
  fetchContactsFromCloud,
  filterSelectedContacts,
  getActiveJourney,
  getActiveSafetyWatch,
  getActiveShareId,
  getPersistentTimer,
  markJourneyArrival,
  markSafetyWatchArrived,
  markSafetyWatchOverdueLocal,
  promoteLiveSessionToOverdueSos,
  registerSafetyWatch,
  savePersistentTimer,
  startLiveSharing,
  stopLiveSharing,
  subscribeToAlertDispatch,
  updateLiveSharingJourneyArrival,
} from '@/lib/safety-service';

const STORAGE_KEY_CONTACTS = 'safenest_trusted_contacts';

const PRESET_DURATIONS: {
  label: string;
  minutes: number;
  description: string;
  icon: 'walk' | 'car' | 'moon' | 'airplane';
}[] = [
  { label: '5 min', minutes: 5, description: 'Quick walk / transit stop', icon: 'walk' },
  { label: '15 min', minutes: 15, description: 'Commute / short drive', icon: 'car' },
  { label: '30 min', minutes: 30, description: 'Walking home / night', icon: 'moon' },
  { label: '60 min', minutes: 60, description: 'Long journey / transit', icon: 'airplane' },
];

function nowMs(): number {
  return Date.now();
}

function makeWatchId(ts: number): string {
  return `watch_${ts}_${Math.random().toString(36).slice(2, 6)}`;
}

function getDispatchSummaryLabel(record: AlertDispatchRecord | null): string {
  if (!record) return '';
  switch (record.overallStatus) {
    case 'accepted':
      return 'Alert request accepted by SMS gateway (delivery unconfirmed until carrier webhook).';
    case 'partially_failed':
      return 'Some recipients were accepted; others failed. Review list or use manual SMS.';
    case 'failed':
      return 'Automated dispatch failed. Use manual SMS fallback below.';
    case 'provider_unconfigured':
      return 'Automated SMS requires Firebase Blaze + Twilio configuration. Use manual SMS fallback below.';
    case 'duplicate_prevented':
      return 'Duplicate emergency notification prevented for this event.';
    default:
      return 'Sending emergency notification...';
  }
}

export default function SafetyTimerScreen() {
  const router = useRouter();

  // Configuration
  const [selectedMinutes, setSelectedMinutes] = useState(15);
  const [activityNote, setActivityNote] = useState('Walking home');
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [consentAccepted, setConsentAccepted] = useState(false);

  // Active Timer & Linked Watch State
  const [isActive, setIsActive] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(15 * 60);
  const [initialSeconds, setInitialSeconds] = useState(15 * 60);
  const [isExpired, setIsExpired] = useState(false);
  const [startTime, setStartTime] = useState<string | null>(null);
  const [estimatedArrival, setEstimatedArrival] = useState<string | null>(null);
  const [activeWatch, setActiveWatch] = useState<SafetyWatchRecord | null>(null);
  const [linkedJourney, setLinkedJourney] = useState<JourneySession | null>(null);
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const [arrivalConfirmed, setArrivalConfirmed] = useState(false);
  const [latestDispatch, setLatestDispatch] = useState<AlertDispatchRecord | null>(null);
  const [isStarting, setIsStarting] = useState(false);

  const timerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const targetEndTimeRef = useRef<number | null>(null);
  const activeWatchRef = useRef<SafetyWatchRecord | null>(null);
  const linkedJourneyRef = useRef<JourneySession | null>(null);
  const contactsRef = useRef<TrustedContact[]>([]);
  const selectedIdsRef = useRef<string[]>([]);
  const initialSecondsRef = useRef<number>(15 * 60);
  const activityNoteRef = useRef<string>('Walking home');
  const activeShareIdRef = useRef<string | null>(null);
  const overdueEscalatedRef = useRef<boolean>(false);
  const dispatchUnsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    activeShareIdRef.current = activeShareId;
  }, [activeShareId]);

  useEffect(() => {
    activeWatchRef.current = activeWatch;
  }, [activeWatch]);

  useEffect(() => {
    linkedJourneyRef.current = linkedJourney;
  }, [linkedJourney]);

  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);

  useEffect(() => {
    selectedIdsRef.current = selectedContactIds;
  }, [selectedContactIds]);

  useEffect(() => {
    initialSecondsRef.current = initialSeconds;
  }, [initialSeconds]);

  useEffect(() => {
    activityNoteRef.current = activityNote;
  }, [activityNote]);

  function triggerVibration(pattern: number | number[]) {
    if (Platform.OS !== 'web') {
      try {
        Vibration.vibrate(pattern);
      } catch {
        // Fallback
      }
    }
  }

  function watchDispatchRecord(dispatchId: string) {
    if (dispatchUnsubRef.current) {
      dispatchUnsubRef.current();
    }
    dispatchUnsubRef.current = subscribeToAlertDispatch(dispatchId, (rec) => {
      if (rec) setLatestDispatch(rec);
    });
  }

  async function triggerOverdueEscalation() {
    if (overdueEscalatedRef.current) return;
    overdueEscalatedRef.current = true;

    const watch = activeWatchRef.current;
    const journey = linkedJourneyRef.current;
    const currentShareId = watch?.shareId || journey?.shareId || activeShareIdRef.current || '';
    const escalatedAt = nowMs();

    if (watch) {
      await markSafetyWatchOverdueLocal(watch.id);
      setActiveWatch((prev) => (prev ? { ...prev, status: 'overdue', escalatedAt } : null));
    }

    if (currentShareId) {
      await promoteLiveSessionToOverdueSos(currentShareId, escalatedAt);
    }

    const chosenContacts = filterSelectedContacts(
      contactsRef.current,
      watch?.selectedContactIds?.length
        ? watch.selectedContactIds
        : selectedIdsRef.current.length > 0
          ? selectedIdsRef.current
          : undefined
    );

    if (chosenContacts.length > 0 && currentShareId) {
      const coords = await acquireRealCurrentPosition('Safe Arrival Overdue Escalation', {
        silent: true,
      });
      const dispatch = await dispatchEmergencyAlert({
        shareId: currentShareId,
        type: 'overdue',
        idempotencyKey: `overdue_${watch?.id || currentShareId}`,
        contacts: chosenContacts,
        coords: coords
          ? { latitude: coords.latitude, longitude: coords.longitude }
          : null,
        journey: watch?.journey || (journey ? buildPublicJourney(journey) : null),
      });
      setLatestDispatch(dispatch);
      watchDispatchRecord(dispatch.id);
    }
  }

  function buildPublicJourney(journey: JourneySession): JourneyPublicInfo {
    const fallbackEta = journey.etaTimestamp || journey.startedAt + journey.expectedDurationMinutes * 60 * 1000;
    return {
      journeyName: journey.journeyName,
      pickup: journey.pickup,
      destination: journey.destination,
      ...(journey.driverName ? { driverName: journey.driverName } : {}),
      ...(journey.driverPhone ? { driverPhone: journey.driverPhone } : {}),
      ...(journey.vehiclePlate ? { vehiclePlate: journey.vehiclePlate } : {}),
      ...(journey.vehicleModel ? { vehicleModel: journey.vehicleModel } : {}),
      ...(journey.rideReference ? { rideReference: journey.rideReference } : {}),
      expectedDurationMinutes: journey.expectedDurationMinutes,
      etaTimestamp: fallbackEta,
      ...(journey.arrivedSafely ? { arrivedSafely: true } : {}),
      ...(journey.notes ? { notes: journey.notes } : {}),
    };
  }

  function handleTimerExpired() {
    setIsActive(false);
    setIsExpired(true);
    triggerVibration([0, 600, 200, 600, 200, 900]);

    const currentWatch = activeWatchRef.current;
    const initSecs = initialSecondsRef.current;
    const note = activityNoteRef.current;
    const shareIdForTimer = currentWatch?.shareId || linkedJourneyRef.current?.shareId || activeShareIdRef.current;

    if (targetEndTimeRef.current) {
      void savePersistentTimer({
        isActive: false,
        initialSeconds: initSecs,
        targetEndTime: targetEndTimeRef.current,
        activityNote: note,
        startedAt: targetEndTimeRef.current - initSecs * 1000,
        status: 'overdue',
        ...(currentWatch?.id ? { watchId: currentWatch.id } : {}),
        ...(shareIdForTimer ? { shareId: shareIdForTimer } : {}),
      });
    }

    void triggerOverdueEscalation();

    Alert.alert(
      '⚠️ Safety Timer Expired!',
      `You have not checked in for: "${note}". Selected contacts are notified via overdue protocol when configured. Confirm safety or trigger full SOS.`,
      [
        {
          text: 'I Have Arrived Safely',
          style: 'cancel',
          onPress: () => {
            void checkInSafe();
          },
        },
        {
          text: 'Trigger SOS Now',
          style: 'destructive',
          onPress: () => {
            setIsExpired(false);
            void clearPersistentTimer();
            router.push({ pathname: '/', params: { trigger: 'sos' } });
          },
        },
      ]
    );
  }

  function runTimerLoop() {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
    }

    timerIntervalRef.current = setInterval(() => {
      if (!targetEndTimeRef.current) return;
      const remaining = Math.max(0, Math.round((targetEndTimeRef.current - nowMs()) / 1000));
      setRemainingSeconds(remaining);

      if (remaining <= 0) {
        if (timerIntervalRef.current) {
          clearInterval(timerIntervalRef.current);
          timerIntervalRef.current = null;
        }
        handleTimerExpired();
      }
    }, 1000);
  }

  // Resync countdown & catch overdue expiration immediately whenever app returns to foreground
  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' || !targetEndTimeRef.current) return;
      const remaining = Math.max(0, Math.round((targetEndTimeRef.current - nowMs()) / 1000));
      setRemainingSeconds(remaining);
      if (remaining <= 0 && !overdueEscalatedRef.current) {
        if (timerIntervalRef.current) {
          clearInterval(timerIntervalRef.current);
          timerIntervalRef.current = null;
        }
        handleTimerExpired();
      }
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Restore persistent timer, active watch, linked journey, and contacts on mount
  useEffect(() => {
    async function restoreWatchState() {
      let loadedContacts: TrustedContact[] = [];
      try {
        const raw = await SecureStore.getItemAsync(STORAGE_KEY_CONTACTS);
        if (raw) {
          loadedContacts = JSON.parse(raw) as TrustedContact[];
        } else if (auth.currentUser) {
          const cloud = await fetchContactsFromCloud(auth.currentUser.uid);
          if (cloud) loadedContacts = cloud;
        }
      } catch {
        // Best-effort contact load
      }
      setContacts(loadedContacts);
      contactsRef.current = loadedContacts;
      const defaultSelected = filterSelectedContacts(loadedContacts).map((c) => c.id);
      setSelectedContactIds(defaultSelected);
      selectedIdsRef.current = defaultSelected;

      const [saved, watch, journey, watchShareId] = await Promise.all([
        getPersistentTimer(),
        getActiveSafetyWatch(),
        getActiveJourney(),
        getActiveShareId('safety_watch'),
      ]);

      if (watch) {
        setActiveWatch(watch);
        activeWatchRef.current = watch;
        overdueEscalatedRef.current = watch.status === 'overdue' && Boolean(watch.escalatedAt);
      }
      if (journey) {
        setLinkedJourney(journey);
        linkedJourneyRef.current = journey;
        if (journey.arrivedSafely) setArrivalConfirmed(true);
      }
      const scopedShareId = watch?.shareId || journey?.shareId || saved?.shareId || watchShareId;
      if (scopedShareId) {
        setActiveShareId(scopedShareId);
        activeShareIdRef.current = scopedShareId;
      }

      if (saved && (saved.isActive || saved.status === 'overdue')) {
        setActivityNote(saved.activityNote);
        activityNoteRef.current = saved.activityNote;
        setInitialSeconds(saved.initialSeconds);
        initialSecondsRef.current = saved.initialSeconds;
        targetEndTimeRef.current = saved.targetEndTime;

        const start = new Date(saved.startedAt);
        setStartTime(start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

        const arrival = new Date(saved.targetEndTime);
        setEstimatedArrival(arrival.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

        const remaining = Math.max(0, Math.round((saved.targetEndTime - nowMs()) / 1000));
        setRemainingSeconds(remaining);

        if (saved.status === 'overdue' || remaining <= 0) {
          setIsActive(false);
          setIsExpired(true);
          if (!overdueEscalatedRef.current) {
            void savePersistentTimer({
              ...saved,
              isActive: false,
              status: 'overdue',
            });
            void triggerOverdueEscalation();
          }
        } else {
          setIsActive(true);
          setIsExpired(false);
          runTimerLoop();
        }
      }
    }

    void restoreWatchState();

    return () => {
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
      }
      if (dispatchUnsubRef.current) {
        dispatchUnsubRef.current();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleContactChoice(id: string) {
    setSelectedContactIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function startTimer() {
    if (isStarting) return;
    const chosenContacts = filterSelectedContacts(
      contacts,
      selectedContactIds.length > 0 ? selectedContactIds : undefined
    );

    if (chosenContacts.length > 0 && !consentAccepted) {
      Alert.alert(
        'Consent Required',
        'Please confirm consent to share your live location link and overdue alert with your selected contacts.'
      );
      return;
    }

    setIsStarting(true);
    overdueEscalatedRef.current = false;
    try {
      const totalSecs = selectedMinutes * 60;
      const now = nowMs();
      const targetEnd = now + totalSecs * 1000;
      const watchId = makeWatchId(now);
      // Keep Safe Arrival Watch independent from SOS by only reusing an active Journey's shareId
      // (or an existing safety_watch shareId), never an SOS shareId.
      let currentShareId =
        linkedJourneyRef.current?.shareId || (await getActiveShareId('safety_watch')) || '';
      const trimmedNote = activityNote.trim() || 'Safe Arrival Watch';

      if (chosenContacts.length > 0 && consentAccepted && !currentShareId) {
        const trackResult = await startUnifiedTracking('safety_watch', {
          featureName: 'Safe Arrival Watch',
          promptForBackground: false,
        });
        if (!trackResult.started || !trackResult.coords) {
          return;
        }

        const watchJourneyInfo: JourneyPublicInfo = {
          journeyName: trimmedNote,
          pickup: 'Current Location',
          destination: trimmedNote,
          expectedDurationMinutes: selectedMinutes,
          etaTimestamp: targetEnd,
          notes: `Standalone Safe Arrival Watch (${selectedMinutes} min)`,
        };

        const shareResult = await startLiveSharing({
          initialCoords: trackResult.coords,
          note: `Safe Arrival Watch: ${trimmedNote}`,
          durationMinutes: Math.max(selectedMinutes + 60, 120),
          isSOS: false,
          journey: watchJourneyInfo,
          consumer: 'safety_watch',
        });
        currentShareId = shareResult.shareId;
        setActiveShareId(currentShareId);
        activeShareIdRef.current = currentShareId;

        const dispatch = await dispatchEmergencyAlert({
          shareId: currentShareId,
          type: 'journey',
          idempotencyKey: `watch_start_${watchId}`,
          contacts: chosenContacts,
          coords: { latitude: trackResult.coords.latitude, longitude: trackResult.coords.longitude },
          journey: watchJourneyInfo,
        });
        setLatestDispatch(dispatch);
        watchDispatchRecord(dispatch.id);
      }

      const watchRecord = await registerSafetyWatch({
        watchId,
        shareId: currentShareId,
        etaTimestamp: targetEnd,
        selectedContactIds: chosenContacts.map((c) => c.id),
        journey: {
          journeyName: trimmedNote,
          pickup: linkedJourney?.pickup || 'Current Location',
          destination: linkedJourney?.destination || trimmedNote,
          expectedDurationMinutes: selectedMinutes,
          etaTimestamp: targetEnd,
        },
      });
      setActiveWatch(watchRecord);
      activeWatchRef.current = watchRecord;
      setArrivalConfirmed(false);

      targetEndTimeRef.current = targetEnd;
      setInitialSeconds(totalSecs);
      initialSecondsRef.current = totalSecs;
      setRemainingSeconds(totalSecs);
      setIsActive(true);
      setIsExpired(false);

      const startDate = new Date(now);
      setStartTime(startDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

      const arrival = new Date(targetEnd);
      setEstimatedArrival(arrival.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

      triggerVibration([0, 200, 100, 200]);

      await savePersistentTimer({
        isActive: true,
        initialSeconds: totalSecs,
        targetEndTime: targetEnd,
        activityNote: trimmedNote,
        startedAt: now,
        status: 'running',
        watchId: watchRecord.id,
        ...(currentShareId ? { shareId: currentShareId } : {}),
      });

      runTimerLoop();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not arm Safe Arrival Watch.';
      Alert.alert('Safe Arrival Watch Error', msg);
    } finally {
      setIsStarting(false);
    }
  }

  async function checkInSafe() {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    targetEndTimeRef.current = null;
    overdueEscalatedRef.current = false;
    setIsActive(false);
    setIsExpired(false);
    setArrivalConfirmed(true);
    triggerVibration(200);

    await clearPersistentTimer();

    const watch = activeWatchRef.current;
    const journey = linkedJourneyRef.current;

    if (watch) {
      await markSafetyWatchArrived(watch.id);
      setActiveWatch((prev) => (prev ? { ...prev, status: 'arrived', arrivedAt: nowMs() } : null));
    }

    if (journey) {
      await markJourneyArrival(journey.id);
      setLinkedJourney((prev) => (prev ? { ...prev, arrivedSafely: true } : null));
    }

    const shareIdToKeep = watch?.shareId || journey?.shareId || activeShareIdRef.current;
    if (shareIdToKeep) {
      await updateLiveSharingJourneyArrival(shareIdToKeep, true);
      const chosenContacts = filterSelectedContacts(
        contactsRef.current,
        watch?.selectedContactIds?.length
          ? watch.selectedContactIds
          : journey?.selectedContactIds
      );
      if (chosenContacts.length > 0) {
        const dispatch = await dispatchEmergencyAlert({
          shareId: shareIdToKeep,
          type: 'arrival',
          idempotencyKey: `arrival_${watch?.id || journey?.id || shareIdToKeep}`,
          contacts: chosenContacts,
          journey: watch?.journey || (journey ? buildPublicJourney(journey) : null),
        });
        setLatestDispatch(dispatch);
        watchDispatchRecord(dispatch.id);
      }
    } else {
      await stopUnifiedTracking('safety_watch');
    }

    Alert.alert(
      'Safe Arrival Verified!',
      shareIdToKeep
        ? `You checked in safely for "${activityNoteRef.current}". Live location sharing remains active until you tap "Stop Live Sharing".`
        : `You checked in safely for "${activityNoteRef.current}". Sentinel deactivated.`,
      [{ text: 'OK' }]
    );
  }

  async function handleStopLiveSharingManually() {
    const watch = activeWatchRef.current;
    const journey = linkedJourneyRef.current;
    const shareIdToRevoke = watch?.shareId || journey?.shareId || activeShareIdRef.current;
    if (!shareIdToRevoke) return;
    Alert.alert(
      'Stop Live Sharing?',
      'This will immediately revoke the live tracking link so contacts can no longer view your location.',
      [
        { text: 'Keep Sharing', style: 'cancel' },
        {
          text: 'Stop & Revoke Link',
          style: 'destructive',
          onPress: async () => {
            await stopUnifiedTracking('safety_watch');
            await stopLiveSharing(shareIdToRevoke, 'revoked');
            setActiveShareId(null);
            activeShareIdRef.current = null;
            Alert.alert('Tracking Revoked', 'Your live tracking link has been stopped and revoked.');
          },
        },
      ]
    );
  }

  function handleManualSmsFallback() {
    const watch = activeWatchRef.current;
    const journey = linkedJourneyRef.current;
    const shareId = watch?.shareId || journey?.shareId || activeShareIdRef.current;
    const chosenContacts = filterSelectedContacts(
      contactsRef.current,
      selectedIdsRef.current.length > 0 ? selectedIdsRef.current : undefined
    );
    if (chosenContacts.length === 0) {
      Alert.alert('No Contacts Selected', 'Select at least one trusted contact to open SMS.');
      return;
    }
    const text =
      latestDispatch?.messagePreview ||
      buildEmergencyAlertMessage({
        type: isExpired ? 'overdue' : arrivalConfirmed ? 'arrival' : 'journey',
        userName: auth.currentUser?.email ? auth.currentUser.email.split('@')[0] : 'SafeNest User',
        trackingUrl: shareId ? buildTrackingUrl(shareId) : '',
        timestamp: nowMs(),
        journey: watch?.journey || (journey ? buildPublicJourney(journey) : null),
      });
    const smsUri = buildManualSmsUri(chosenContacts, text);
    if (smsUri) {
      void Linking.openURL(smsUri).catch(() => {
        void Share.share({ message: text }).catch(() => {
          Alert.alert('SMS Unavailable', 'Could not open SMS composer on this device.');
        });
      });
    }
  }

  function extendTimer(additionalMinutes: number) {
    const additionalSecs = additionalMinutes * 60;
    const now = nowMs();
    if (targetEndTimeRef.current) {
      targetEndTimeRef.current += additionalSecs * 1000;
    } else {
      targetEndTimeRef.current = now + (remainingSeconds + additionalSecs) * 1000;
    }

    const updatedRemaining = Math.max(0, Math.round((targetEndTimeRef.current - now) / 1000));
    const nextInitial = initialSecondsRef.current + additionalSecs;
    setRemainingSeconds(updatedRemaining);
    setInitialSeconds(nextInitial);
    initialSecondsRef.current = nextInitial;
    triggerVibration(150);

    const updatedArrival = new Date(targetEndTimeRef.current);
    setEstimatedArrival(updatedArrival.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

    const watch = activeWatchRef.current;
    const shareIdForTimer = watch?.shareId || linkedJourneyRef.current?.shareId || activeShareIdRef.current;

    void savePersistentTimer({
      isActive: true,
      initialSeconds: nextInitial,
      targetEndTime: targetEndTimeRef.current,
      activityNote: activityNoteRef.current,
      startedAt: now - (nextInitial - updatedRemaining) * 1000,
      status: 'running',
      ...(watch?.id ? { watchId: watch.id } : {}),
      ...(shareIdForTimer ? { shareId: shareIdForTimer } : {}),
    });

    if (watch) {
      void registerSafetyWatch({
        watchId: watch.id,
        shareId: watch.shareId,
        etaTimestamp: targetEndTimeRef.current,
        selectedContactIds: watch.selectedContactIds,
        journey: watch.journey
          ? { ...watch.journey, etaTimestamp: targetEndTimeRef.current }
          : undefined,
      }).then((updated) => {
        setActiveWatch(updated);
        activeWatchRef.current = updated;
      });
    }

    Alert.alert('Window Extended', `Added +${additionalMinutes} minutes to your arrival window.`);
  }

  function cancelTimer() {
    Alert.alert(
      'Cancel Safety Watch?',
      'Are you sure you want to stop this safety timer without confirming safe arrival?',
      [
        { text: 'Keep Running', style: 'cancel' },
        {
          text: 'Stop Watch',
          style: 'destructive',
          onPress: async () => {
            if (timerIntervalRef.current) {
              clearInterval(timerIntervalRef.current);
              timerIntervalRef.current = null;
            }
            targetEndTimeRef.current = null;
            overdueEscalatedRef.current = false;
            setIsActive(false);
            setIsExpired(false);
            await clearPersistentTimer();
            await stopUnifiedTracking('safety_watch');
            const watch = activeWatchRef.current;
            if (watch) {
              await cancelSafetyWatch(watch.id);
              if (watch.shareId && watch.shareId !== linkedJourneyRef.current?.shareId) {
                await stopLiveSharing(watch.shareId, 'revoked');
                setActiveShareId(null);
                activeShareIdRef.current = null;
              }
              setActiveWatch(null);
              activeWatchRef.current = null;
            }
            triggerVibration(100);
          },
        },
      ]
    );
  }

  function adjustMinutes(delta: number) {
    setSelectedMinutes((prev) => Math.max(5, Math.min(180, prev + delta)));
  }

  function formatTime(totalSecs: number) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }

  const progressPercent = initialSeconds > 0
    ? Math.max(0, Math.min(100, Math.round(((initialSeconds - remainingSeconds) / initialSeconds) * 100)))
    : 0;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Navigation & Status Header */}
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
            accessible={true}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="chevron-back" size={16} color={Palette.textPrimary} />
            <Text style={styles.backBtnText}>Back</Text>
          </TouchableOpacity>

          <SafeNestBrandBadge />

          <StatusBadge
            label={isActive ? 'Active' : 'Ready'}
            variant={isActive ? 'lime' : 'neutral'}
            pulse={isActive}
          />
        </View>

        {/* Clean Header */}
        <View style={styles.editorialHeader}>
          <Text style={styles.heading}>Safe Arrival Watch</Text>
          <Text style={styles.subheading}>
            Set a check-in timer to alert trusted contacts if you do not confirm arrival.
          </Text>
        </View>

        {/* Expired Warning Banner */}
        {isExpired && (
          <GlassCard variant="danger" style={styles.expiredBanner}>
            <View style={styles.expiredHeader}>
              <View style={styles.expiredIconOrb}>
                <Ionicons name="alert" size={20} color={Palette.accentCoral} />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.expiredTitle}>ARRIVAL CHECK-IN OVERDUE</Text>
                <Text style={styles.expiredDesc}>
                  Your timer ended without a check-in. Confirm arrival or send an alert below.
                </Text>
              </View>
            </View>

            <View style={styles.expiredActions}>
              <TacticalButton
                label="I Have Arrived"
                variant="primary"
                onPress={() => void checkInSafe()}
                style={styles.expiredBtn}
              />
              <TacticalButton
                label="Trigger SOS"
                variant="coral"
                onPress={() => router.push({ pathname: '/', params: { trigger: 'sos' } })}
                style={styles.expiredBtn}
              />
            </View>
            <TacticalButton
              label="Send Overdue SMS"
              variant="secondary"
              icon={<Ionicons name="chatbox-ellipses-outline" size={16} color={Palette.textPrimary} />}
              onPress={handleManualSmsFallback}
              style={styles.manualSmsBtn}
            />
          </GlassCard>
        )}

        {/* Arrival Confirmed + Manual Stop Sharing Banner */}
        {arrivalConfirmed && !isActive && (
          <GlassCard style={styles.arrivedCard}>
            <View style={styles.arrivedRow}>
              <Ionicons name="checkmark-circle" size={20} color={Palette.accentLime} />
              <Text style={styles.arrivedTitle}>Safe Arrival Confirmed</Text>
            </View>
            <Text style={styles.arrivedDesc}>
              {activeShareId
                ? 'Live GPS sharing remains active until you tap Stop Sharing below.'
                : 'Your Safe Arrival Watch has ended.'}
            </Text>
            {activeShareId ? (
              <TacticalButton
                label="Stop Live Sharing"
                variant="coral"
                onPress={() => void handleStopLiveSharingManually()}
                style={styles.stopShareBtn}
              />
            ) : null}
          </GlassCard>
        )}

        {/* Dispatch Status Card */}
        {latestDispatch && (
          <GlassCard style={styles.dispatchCard}>
            <Text style={styles.configCardTitle}>
              ALERT STATUS ({latestDispatch.type.toUpperCase()})
            </Text>
            <Text style={styles.dispatchSummary}>{getDispatchSummaryLabel(latestDispatch)}</Text>
            {Object.values(latestDispatch.recipients || {}).map((r) => (
              <View key={r.contactId} style={styles.recipientRow}>
                <Text style={styles.recipientName}>{r.name}</Text>
                <Text
                  style={[
                    styles.recipientBadge,
                    r.status === 'delivered'
                      ? styles.badgeLime
                      : r.status === 'failed'
                        ? styles.badgeCoral
                        : styles.badgeTeal,
                  ]}
                >
                  {r.status === 'sent' ? 'SENT (UNCONFIRMED)' : r.status.toUpperCase()}
                </Text>
              </View>
            ))}
            <TacticalButton
              label="Send SMS Manually"
              variant="secondary"
              icon={<Ionicons name="chatbox-ellipses-outline" size={16} color={Palette.textPrimary} />}
              onPress={handleManualSmsFallback}
              style={styles.manualSmsBtn}
            />
          </GlassCard>
        )}

        {/* Active Watch Card */}
        {isActive ? (
          <GlassCard variant="elevated" style={styles.activeCard}>
            <View style={styles.activeBadgeRow}>
              <View style={styles.activePill}>
                <View style={styles.activeDot} />
                <Text style={styles.activePillText}>WATCH ACTIVE</Text>
              </View>
              <Text style={styles.progressPercentText}>{progressPercent}% elapsed</Text>
            </View>

            <Text style={styles.destinationTitle}>&ldquo;{activityNote}&rdquo;</Text>

            {/* Linked Journey / Cab Summary if present */}
            {(linkedJourney || activeWatch?.journey) && (
              <View style={styles.linkedJourneyBox}>
                <Text style={styles.linkedJourneyLabel}>LINKED TRIP</Text>
                <Text style={styles.linkedJourneyLine}>
                  {(linkedJourney || activeWatch?.journey)?.pickup} →{' '}
                  {(linkedJourney || activeWatch?.journey)?.destination}
                </Text>
                {((linkedJourney || activeWatch?.journey)?.vehiclePlate ||
                  (linkedJourney || activeWatch?.journey)?.vehicleModel) && (
                  <Text style={styles.linkedJourneyLine}>
                    Vehicle:{' '}
                    {[(linkedJourney || activeWatch?.journey)?.vehicleModel, (linkedJourney || activeWatch?.journey)?.vehiclePlate]
                      .filter(Boolean)
                      .join(' • ')}
                  </Text>
                )}
                {(linkedJourney || activeWatch?.journey)?.driverName && (
                  <Text style={styles.linkedJourneyLine}>
                    Driver: {(linkedJourney || activeWatch?.journey)?.driverName}
                    {(linkedJourney || activeWatch?.journey)?.driverPhone
                      ? ` (${(linkedJourney || activeWatch?.journey)?.driverPhone})`
                      : ''}
                  </Text>
                )}
              </View>
            )}

            {/* Digital Countdown */}
            <View style={styles.clockRing}>
              <Text style={styles.clockDigits}>{formatTime(remainingSeconds)}</Text>
              <Text style={styles.clockSub}>REMAINING</Text>
            </View>

            {/* Progress Bar */}
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${progressPercent}%` }]} />
            </View>

            <View style={styles.metaStrip}>
              <View style={styles.metaItem}>
                <Text style={styles.metaLabel}>STARTED</Text>
                <Text style={styles.metaVal}>{startTime ?? '—'}</Text>
              </View>
              <View style={styles.metaDivider} />
              <View style={styles.metaItem}>
                <Text style={styles.metaLabel}>EXPECTED ARRIVAL</Text>
                <Text style={[styles.metaVal, { color: Palette.accentLime }]}>{estimatedArrival ?? '—'}</Text>
              </View>
            </View>

            {/* Primary Check-In Button */}
            <TacticalButton
              label="I Have Arrived Safely"
              variant="primary"
              icon={<Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />}
              onPress={() => void checkInSafe()}
              style={styles.checkInBtn}
            />

            <View style={styles.activeAuxRow}>
              <TacticalButton
                label="+15 Min"
                variant="secondary"
                icon={<Ionicons name="add-circle-outline" size={16} color={Palette.textPrimary} />}
                onPress={() => extendTimer(15)}
                style={styles.auxBtn}
              />
              <TacticalButton
                label="Cancel Watch"
                variant="ghost"
                onPress={cancelTimer}
                style={styles.auxBtn}
              />
            </View>
          </GlassCard>
        ) : (
          /* Configuration View */
          <View style={styles.configConsole}>
            {/* Destination Note Card */}
            <GlassCard style={styles.inputCard}>
              <Text style={styles.configCardTitle}>TRIP NOTE</Text>
              <TextInput
                style={styles.noteInput}
                placeholder="e.g. Walking home, Cab ride"
                placeholderTextColor={Palette.textMuted}
                value={activityNote}
                onChangeText={setActivityNote}
              />
            </GlassCard>

            {/* Preset Cards Grid */}
            <View style={styles.presetSectionHeader}>
              <Text style={styles.presetSectionTitle}>ARRIVAL WINDOW</Text>
              <Text style={styles.presetSectionMeta}>{selectedMinutes} min</Text>
            </View>

            <View style={styles.presetsGrid}>
              {PRESET_DURATIONS.map((preset) => {
                const isSelected = selectedMinutes === preset.minutes;
                return (
                  <TouchableOpacity
                    key={preset.minutes}
                    style={[styles.presetCard, isSelected && styles.presetCardSelected]}
                    onPress={() => setSelectedMinutes(preset.minutes)}
                    activeOpacity={0.82}
                  >
                    <View style={styles.presetTop}>
                      <Ionicons
                        name={preset.icon}
                        size={18}
                        color={isSelected ? Palette.accentLime : Palette.textMuted}
                      />
                      <Text style={[styles.presetLabel, isSelected && styles.presetLabelSelected]}>
                        {preset.label}
                      </Text>
                    </View>
                    <Text style={styles.presetDesc}>{preset.description}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Custom Minutes Stepper */}
            <GlassCard style={styles.stepperCard}>
              <View>
                <Text style={styles.stepperTitle}>Custom Duration</Text>
                <Text style={styles.stepperSub}>Adjust by 5 minutes</Text>
              </View>
              <View style={styles.stepperControls}>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => adjustMinutes(-5)}>
                  <Ionicons name="remove" size={18} color={Palette.textPrimary} />
                </TouchableOpacity>
                <Text style={styles.stepperNumber}>{selectedMinutes}m</Text>
                <TouchableOpacity style={styles.stepperBtn} onPress={() => adjustMinutes(5)}>
                  <Ionicons name="add" size={18} color={Palette.textPrimary} />
                </TouchableOpacity>
              </View>
            </GlassCard>

            {/* Trusted Contacts Selection & Explicit Consent */}
            <GlassCard style={styles.inputCard}>
              <Text style={styles.configCardTitle}>NOTIFY CONTACTS</Text>
              {contacts.length > 0 ? (
                <View style={styles.contactChipWrap}>
                  {contacts.map((c) => {
                    const selected = selectedContactIds.includes(c.id);
                    return (
                      <TouchableOpacity
                        key={c.id}
                        style={[styles.contactChip, selected && styles.contactChipSelected]}
                        onPress={() => toggleContactChoice(c.id)}
                        activeOpacity={0.8}
                      >
                        <Ionicons
                          name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                          size={15}
                          color={selected ? Palette.accentLime : Palette.textMuted}
                        />
                        <Text
                          style={[
                            styles.contactChipText,
                            selected && styles.contactChipTextSelected,
                          ]}
                        >
                          {c.name}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ) : (
                <TouchableOpacity onPress={() => router.push('/contacts')}>
                  <Text style={styles.noContactsHint}>
                    No contacts saved yet. Tap to add Safe Circle contacts.
                  </Text>
                </TouchableOpacity>
              )}

              {contacts.length > 0 && (
                <TouchableOpacity
                  style={styles.consentRow}
                  onPress={() => setConsentAccepted((prev) => !prev)}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name={consentAccepted ? 'checkbox' : 'square-outline'}
                    size={20}
                    color={consentAccepted ? Palette.accentLime : Palette.textMuted}
                  />
                  <Text style={styles.consentText}>
                    I consent to share my live GPS link and notify selected contacts if my arrival window becomes overdue (including while app is backgrounded).
                  </Text>
                </TouchableOpacity>
              )}
            </GlassCard>

            {/* Start Button */}
            <TacticalButton
              label={
                isStarting
                  ? 'Starting Watch...'
                  : `Start Arrival Watch (${selectedMinutes} min)`
              }
              variant="primary"
              icon={<Ionicons name="shield-checkmark" size={18} color="#FFFFFF" />}
              onPress={() => void startTimer()}
              disabled={isStarting}
              style={styles.engageBtn}
            />
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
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
    marginBottom: Spacing.four,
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
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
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
    color: Palette.accentLime,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
    marginBottom: 6,
  },
  heading: {
    color: Palette.textPrimary,
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: -0.5,
    marginBottom: 6,
  },
  subheading: {
    color: Palette.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },

  // Overdue Banner
  expiredBanner: {
    marginBottom: Spacing.four,
  },
  expiredHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: Spacing.three,
  },
  expiredIconOrb: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Palette.accentCoralSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expiredTitle: {
    color: Palette.accentCoral,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1,
  },
  expiredDesc: {
    color: Palette.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  expiredActions: {
    flexDirection: 'row',
    gap: 10,
  },
  expiredBtn: {
    flex: 1,
    minHeight: 44,
  },

  // Active Journey Card
  activeCard: {
    padding: Spacing.four,
    marginBottom: Spacing.four,
    alignItems: 'center',
  },
  activeBadgeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    width: '100%',
    marginBottom: Spacing.two,
  },
  activePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  activeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.accentLime,
  },
  activePillText: {
    color: Palette.accentLime,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
  },
  progressPercentText: {
    color: Palette.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  destinationTitle: {
    color: Palette.textPrimary,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    marginVertical: Spacing.two,
  },
  clockRing: {
    width: 200,
    height: 120,
    borderRadius: Radius.lg,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: Spacing.three,
  },
  clockDigits: {
    color: Palette.textPrimary,
    fontSize: 48,
    fontWeight: '900',
    letterSpacing: 2,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  clockSub: {
    color: Palette.accentLime,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.5,
    marginTop: 4,
  },
  progressTrack: {
    width: '100%',
    height: 6,
    borderRadius: 3,
    backgroundColor: Palette.bgElevated,
    overflow: 'hidden',
    marginBottom: Spacing.three,
  },
  progressFill: {
    height: '100%',
    backgroundColor: Palette.accentLime,
    borderRadius: 3,
  },
  metaStrip: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    width: '100%',
    paddingVertical: Spacing.two,
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    marginBottom: Spacing.four,
  },
  metaItem: {
    alignItems: 'center',
  },
  metaDivider: {
    width: 1,
    height: '80%',
    backgroundColor: Palette.borderSubtle,
    alignSelf: 'center',
  },
  metaLabel: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 2,
  },
  metaVal: {
    color: Palette.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  checkInBtn: {
    width: '100%',
    marginBottom: 10,
  },
  activeAuxRow: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  auxBtn: {
    flex: 1,
    minHeight: 42,
  },

  // Configuration Console
  configConsole: {
    gap: 12,
  },
  inputCard: {
    padding: Spacing.three,
  },
  configCardTitle: {
    color: Palette.accentLime,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  noteInput: {
    backgroundColor: Palette.bgSecondary,
    color: Palette.textPrimary,
    borderRadius: Radius.md,
    paddingVertical: 12,
    paddingHorizontal: 14,
    fontSize: 14,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  presetSectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: Spacing.two,
  },
  presetSectionTitle: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  presetSectionMeta: {
    color: Palette.accentLime,
    fontSize: 11,
    fontWeight: '800',
  },
  presetsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  presetCard: {
    width: '48.5%',
    backgroundColor: Palette.bgCard,
    borderRadius: Radius.md,
    padding: Spacing.three,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  presetCardSelected: {
    borderColor: Palette.accentLime,
    backgroundColor: Palette.accentLimeSoft,
  },
  presetTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  presetLabel: {
    color: Palette.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  presetLabelSelected: {
    color: Palette.accentLime,
  },
  presetDesc: {
    color: Palette.textMuted,
    fontSize: 11,
    lineHeight: 15,
  },
  stepperCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: Spacing.three,
  },
  stepperTitle: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  stepperSub: {
    color: Palette.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  stepperControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stepperBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperNumber: {
    color: Palette.textPrimary,
    fontSize: 16,
    fontWeight: '800',
    minWidth: 40,
    textAlign: 'center',
  },
  engageBtn: {
    marginTop: Spacing.two,
  },
  flexOne: {
    flex: 1,
  },
  manualSmsBtn: {
    marginTop: Spacing.two,
    minHeight: 42,
  },
  arrivedCard: {
    padding: Spacing.three,
    marginBottom: Spacing.three,
    gap: 8,
  },
  arrivedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  arrivedTitle: {
    color: Palette.accentLime,
    fontSize: 15,
    fontWeight: '800',
  },
  arrivedDesc: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  stopShareBtn: {
    marginTop: 4,
    minHeight: 42,
  },
  dispatchCard: {
    padding: Spacing.three,
    marginBottom: Spacing.three,
    gap: 6,
  },
  dispatchSummary: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 4,
  },
  recipientRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: Palette.borderSubtle,
  },
  recipientName: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  recipientBadge: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  badgeLime: {
    color: Palette.accentLime,
  },
  badgeCoral: {
    color: Palette.accentCoral,
  },
  badgeTeal: {
    color: Palette.accentTeal,
  },
  linkedJourneyBox: {
    width: '100%',
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: Spacing.two,
    marginTop: Spacing.two,
    gap: 3,
  },
  linkedJourneyLabel: {
    color: Palette.accentTeal,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 2,
  },
  linkedJourneyLine: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  contactChipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  contactChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  contactChipSelected: {
    borderColor: Palette.accentLime,
    backgroundColor: Palette.accentLimeSoft,
  },
  contactChipText: {
    color: Palette.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  contactChipTextSelected: {
    color: Palette.accentLime,
    fontWeight: '700',
  },
  noContactsHint: {
    color: Palette.accentTeal,
    fontSize: 12,
    lineHeight: 18,
    textDecorationLine: 'underline',
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: Spacing.three,
    paddingTop: Spacing.two,
    borderTopWidth: 1,
    borderTopColor: Palette.borderSubtle,
  },
  consentText: {
    flex: 1,
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
});
