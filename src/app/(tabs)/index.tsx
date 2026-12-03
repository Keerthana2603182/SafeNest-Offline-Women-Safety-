import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Ionicons } from '@expo/vector-icons';

import { Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { SafeNestBrandBadge } from '@/components/ui/safenest-brand';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import { OnboardingModal } from '@/components/ui/onboarding-modal';
import {
  openAppLocationSettings,
  startUnifiedTracking,
  stopUnifiedTracking,
  subscribeToLocationUpdates,
} from '@/lib/location-tracking';
import {
  AlertDispatchRecord,
  buildEmergencyAlertMessage,
  buildManualSmsUri,
  buildTrackingUrl,
  dispatchEmergencyAlert,
  filterSelectedContacts,
  getActiveJourneyDetailsForEmergency,
  getActiveShareId,
  getActiveSosRecord,
  JourneyPublicInfo,
  saveActiveSosRecord,
  startLiveSharing,
  stopLiveSharing,
  subscribeToAlertDispatch,
  subscribeToConnectionStatus,
  syncContactsToCloud,
  TrustedContact,
} from '@/lib/safety-service';
import { ensureAuthenticatedUser } from '@/lib/firebase';

const STORAGE_KEY = 'safenest_trusted_contacts';
const COUNTDOWN_SECONDS = 5;

const EMERGENCY_SERVICES = [
  { name: 'National Emergency', number: '112', icon: 'shield-alert', desc: 'Central Dispatch & Police' },
  { name: 'Police Direct', number: '100', icon: 'car-sport', desc: 'Immediate Law Enforcement' },
  { name: 'Women Helpline', number: '1091', icon: 'people', desc: '24/7 Dedicated Women Security' },
  { name: 'Ambulance & Trauma', number: '108', icon: 'medkit', desc: 'Medical Emergency Unit' },
];

export default function HomeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ trigger?: string }>();

  // SOS State
  const [countingDown, setCountingDown] = useState(false);
  const [countdown, setCountdown] = useState(COUNTDOWN_SECONDS);
  const [sosActive, setSosActive] = useState(false);
  const [sosLocation, setSosLocation] = useState<{
    latitude: number;
    longitude: number;
    accuracy: number | null;
  } | null>(null);
  const [sosShareId, setSosShareId] = useState<string | null>(null);
  const [sosCloudSynced, setSosCloudSynced] = useState(false);
  const [sosTimestamp, setSosTimestamp] = useState<string | null>(null);
  const [sosLastUpdatedAt, setSosLastUpdatedAt] = useState<number | null>(null);
  const [sosJourney, setSosJourney] = useState<JourneyPublicInfo | null>(null);
  const [sosLimitation, setSosLimitation] = useState<string | null>(null);
  const [sosLocationError, setSosLocationError] = useState<string | null>(null);
  const [sosDispatch, setSosDispatch] = useState<AlertDispatchRecord | null>(null);
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [emergencyModalVisible, setEmergencyModalVisible] = useState(false);
  const [isOnline, setIsOnline] = useState(true);

  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const locationUnsubRef = useRef<(() => void) | null>(null);
  const dispatchUnsubRef = useRef<(() => void) | null>(null);
  const sosShareIdRef = useRef<string | null>(null);

  // Monitor online / offline connection status
  useEffect(() => {
    const unsubscribe = subscribeToConnectionStatus((online) => {
      setIsOnline(online);
      if (online && sosShareIdRef.current) {
        setSosCloudSynced(true);
      }
    });
    return () => {
      unsubscribe();
    };
  }, []);

  // Restore active SOS session if screen remounts while emergency is active
  useEffect(() => {
    async function restoreActiveSos() {
      try {
        const [savedSos, sosId] = await Promise.all([
          getActiveSosRecord(),
          getActiveShareId('sos'),
        ]);
        const resolvedId = savedSos?.shareId || sosId;
        if (!resolvedId) return;

        sosShareIdRef.current = resolvedId;
        setSosShareId(resolvedId);
        setSosActive(true);
        setSosCloudSynced(savedSos?.cloudSynced ?? false);
        setSosTimestamp(savedSos?.timestampLabel ?? 'Active');
        if (savedSos?.journey) {
          setSosJourney(savedSos.journey);
        } else {
          const fallbackJourney = await getActiveJourneyDetailsForEmergency();
          if (fallbackJourney) setSosJourney(fallbackJourney);
        }

        const trackResult = await startUnifiedTracking('sos', {
          featureName: 'Emergency SOS',
          promptForBackground: false,
          silent: true,
          preferFastInitialFix: true,
        });
        if (trackResult.coords) {
          setSosLocation({
            latitude: trackResult.coords.latitude,
            longitude: trackResult.coords.longitude,
            accuracy: trackResult.coords.accuracy,
          });
          setSosLastUpdatedAt(trackResult.coords.timestamp ?? Date.now());
        }
        setSosLimitation(trackResult.limitationMessage);

        locationUnsubRef.current?.();
        locationUnsubRef.current = subscribeToLocationUpdates((next) => {
          setSosLocation({
            latitude: next.latitude,
            longitude: next.longitude,
            accuracy: next.accuracy,
          });
          setSosLastUpdatedAt(next.timestamp ?? Date.now());
        });

        if (savedSos?.dispatchId) {
          dispatchUnsubRef.current?.();
          dispatchUnsubRef.current = subscribeToAlertDispatch(savedSos.dispatchId, (updated) => {
            if (updated) setSosDispatch(updated);
          });
        }
      } catch {
        // Ignore restore errors
      }
    }
    void restoreActiveSos();
  }, []);

  // Shortcut / Voice trigger support (e.g. safenest://?trigger=sos)
  useEffect(() => {
    if (params.trigger === 'sos' && !sosActive && !countingDown) {
      handleStartSOS();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.trigger]);

  // Load contacts from SecureStore
  useEffect(() => {
    async function loadContacts() {
      try {
        const saved = await SecureStore.getItemAsync(STORAGE_KEY);
        if (saved) {
          setContacts(JSON.parse(saved) as TrustedContact[]);
        }
      } catch {
        // Quiet fallback
      }
    }
    loadContacts();
  }, []);

  // Cleanup UI timers and listener subscriptions on unmount (keep unified background tracking alive if SOS active)
  useEffect(() => {
    return () => {
      if (countdownIntervalRef.current) {
        clearInterval(countdownIntervalRef.current);
      }
      locationUnsubRef.current?.();
      dispatchUnsubRef.current?.();
    };
  }, []);

  function triggerVibration(pattern: number | number[]) {
    if (Platform.OS !== 'web') {
      try {
        Vibration.vibrate(pattern);
      } catch {
        // Fallback
      }
    }
  }

  // Start SOS Countdown
  function handleStartSOS() {
    setCountdown(COUNTDOWN_SECONDS);
    setCountingDown(true);
    triggerVibration([0, 400, 200, 400]);

    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
    }

    let remaining = COUNTDOWN_SECONDS;
    countdownIntervalRef.current = setInterval(() => {
      remaining -= 1;
      setCountdown(remaining);
      triggerVibration(150);

      if (remaining <= 0) {
        if (countdownIntervalRef.current) {
          clearInterval(countdownIntervalRef.current);
          countdownIntervalRef.current = null;
        }
        setCountingDown(false);
        void activateSOS();
      }
    }, 1000);
  }

  // Cancel SOS during countdown
  function handleCancelSOS() {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setCountingDown(false);
    setCountdown(COUNTDOWN_SECONDS);
    triggerVibration(100);

    Alert.alert(
      'SOS Alert Cancelled',
      'The emergency countdown was stopped. No alerts were dispatched. You are safe.',
      [{ text: 'OK' }]
    );
  }

  // Immediate Trigger without waiting
  function handleImmediateTrigger() {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setCountingDown(false);
    void activateSOS();
  }

  // Activate SOS
  async function activateSOS() {
    const startedAt = Date.now();
    const timestampLabel = new Date(startedAt).toLocaleTimeString();
    setSosActive(true);
    setSosTimestamp(timestampLabel);
    setSosLocationError(null);
    setSosLimitation(null);
    setSosDispatch(null);
    triggerVibration([0, 500, 200, 500, 200, 500]);

    // Load latest contacts first so selected recipients are dispatched automatically
    let currentContacts = contacts;
    try {
      const saved = await SecureStore.getItemAsync(STORAGE_KEY);
      if (saved) {
        currentContacts = JSON.parse(saved) as TrustedContact[];
        setContacts(currentContacts);
      }
    } catch {
      // Fallback to in-memory contacts
    }
    const selectedContacts = filterSelectedContacts(currentContacts);
    const activeJourneyInfo = await getActiveJourneyDetailsForEmergency();
    setSosJourney(activeJourneyInfo);

    try {
      // Never block SOS live sharing on background-permission Settings modals
      const result = await startUnifiedTracking('sos', {
        featureName: 'Emergency SOS',
        promptForBackground: false,
        preferFastInitialFix: true,
      });

      if (result.started && result.coords) {
        setSosLocation({
          latitude: result.coords.latitude,
          longitude: result.coords.longitude,
          accuracy: result.coords.accuracy,
        });
        setSosLastUpdatedAt(result.coords.timestamp ?? Date.now());
        setSosLimitation(result.limitationMessage);

        // Subscribe UI immediately to high-accuracy GNSS updates
        locationUnsubRef.current?.();
        locationUnsubRef.current = subscribeToLocationUpdates((next) => {
          setSosLocation({
            latitude: next.latitude,
            longitude: next.longitude,
            accuracy: next.accuracy,
          });
          setSosLastUpdatedAt(next.timestamp ?? Date.now());
        });

        // Push real-time SOS session to Firebase Realtime Database immediately
        try {
          if (currentContacts.length > 0) {
            try {
              const uid = await ensureAuthenticatedUser();
              await syncContactsToCloud(uid, currentContacts);
            } catch {
              // Best effort sync when offline
            }
          }

          const { shareId, cloudSynced } = await startLiveSharing({
            initialCoords: result.coords,
            isSOS: true,
            note: activeJourneyInfo?.destination
              ? `EMERGENCY SOS — ${activeJourneyInfo.destination}`
              : 'EMERGENCY SOS DISPATCHED',
            durationMinutes: 120,
            ...(activeJourneyInfo ? { journey: activeJourneyInfo } : {}),
            consumer: 'sos',
          });
          setSosShareId(shareId);
          setSosCloudSynced(cloudSynced);
          sosShareIdRef.current = shareId;

          await saveActiveSosRecord({
            shareId,
            startedAt,
            timestampLabel,
            cloudSynced,
            ...(activeJourneyInfo ? { journey: activeJourneyInfo } : {}),
          });

          // Automatically trigger backend emergency notification dispatch with honest delivery tracking
          if (selectedContacts.length > 0) {
            const dispatchRecord = await dispatchEmergencyAlert({
              shareId,
              type: 'sos',
              idempotencyKey: `sos:${shareId}`,
              contacts: selectedContacts,
              coords: result.coords,
              journey: activeJourneyInfo,
            });
            setSosDispatch(dispatchRecord);
            await saveActiveSosRecord({
              shareId,
              startedAt,
              timestampLabel,
              cloudSynced,
              dispatchId: dispatchRecord.id,
              ...(activeJourneyInfo ? { journey: activeJourneyInfo } : {}),
            });
            dispatchUnsubRef.current?.();
            dispatchUnsubRef.current = subscribeToAlertDispatch(dispatchRecord.id, (updated) => {
              if (updated) setSosDispatch(updated);
            });
          }
        } catch {
          setSosCloudSynced(false);
        }
      } else {
        setSosLocationError(
          result.limitationMessage ??
            'Location permission or GPS is disabled. Emergency calls still work, but live coordinates cannot be shared.'
        );
      }
    } catch {
      setSosLocationError('Could not initialize GPS tracking. Emergency calls are still available.');
    }
  }

  // Deactivate SOS and revoke live tracking link
  function handleDeactivateSOS() {
    Alert.alert(
      'Cancel SOS & Revoke Tracking Link?',
      'This will stop emergency GPS tracking, immediately revoke the live tracking link so recipients can no longer view your location, and return SafeNest to standby.',
      [
        { text: 'Keep Active', style: 'cancel' },
        {
          text: 'I Am Safe (Revoke & Stop)',
          style: 'destructive',
          onPress: async () => {
            locationUnsubRef.current?.();
            locationUnsubRef.current = null;
            dispatchUnsubRef.current?.();
            dispatchUnsubRef.current = null;
            await stopUnifiedTracking('sos');
            await saveActiveSosRecord(null);

            if (sosShareIdRef.current) {
              await stopLiveSharing(sosShareIdRef.current, 'revoked');
              sosShareIdRef.current = null;
              setSosShareId(null);
            }

            setSosActive(false);
            setSosCloudSynced(false);
            setSosLocation(null);
            setSosTimestamp(null);
            setSosLastUpdatedAt(null);
            setSosJourney(null);
            setSosLimitation(null);
            setSosLocationError(null);
            setSosDispatch(null);
            triggerVibration(200);
            Alert.alert('SOS Cancelled & Link Revoked', 'Live coordinates were purged and SafeNest returned to ready state.');
          },
        },
      ]
    );
  }

  // Call Emergency Number
  async function callNumber(phone: string) {
    const url = `tel:` + phone;
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Calling Unavailable', 'Cannot place calls directly on this device: ' + phone);
    }
  }

  // Manual SMS fallback pre-addressed to all selected contacts
  async function shareCoordinates() {
    const selectedContacts = filterSelectedContacts(contacts);
    const trackingUrl = sosShareId ? buildTrackingUrl(sosShareId) : undefined;
    const message = buildEmergencyAlertMessage({
      type: 'sos',
      trackingUrl,
      coords: sosLocation,
      timestamp: sosLastUpdatedAt ?? Date.now(),
      journey: sosJourney,
    });
    const smsUrl = buildManualSmsUri(selectedContacts, message);

    try {
      await Linking.openURL(smsUrl);
    } catch {
      try {
        await Share.share({ message });
      } catch {
        Alert.alert('Manual SOS Message', message);
      }
    }
  }

  function copyTrackingLink() {
    if (sosShareId) {
      const url = buildTrackingUrl(sosShareId);
      void Share.share({ message: 'SafeNest Live Tracking: ' + url, url });
    }
  }

  return (
    <View style={styles.root}>
      <OnboardingModal />

      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Top Navigation & Connectivity Bar */}
        <View style={styles.topNav}>
          <SafeNestBrandBadge
            variant="header"
            label="SafeNest"
            logoSize={30}
            style={styles.homeBrandBadge}
          />

          <View style={styles.topActions}>
            <StatusBadge
              label={isOnline ? 'Online' : 'Offline'}
              variant={isOnline ? 'lime' : 'warning'}
              pulse={isOnline}
            />
            <TouchableOpacity
              style={styles.hotlineQuickBtn}
              onPress={() => setEmergencyModalVisible(true)}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel="Emergency directory hotlines"
            >
              <Ionicons name="call" size={16} color={Palette.textPrimary} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Welcoming Header */}
        <View style={styles.editorialHeader}>
          <Text style={styles.heroTitle}>
            {sosActive ? 'SOS Alert Active' : 'Stay safe.'}
          </Text>
          {sosActive && sosTimestamp ? (
            <Text style={styles.heroSubtitle}>Started at {sosTimestamp}</Text>
          ) : null}
        </View>

        {/* Active Emergency SOS Banner (when triggered) */}
        {sosActive && (
          <GlassCard variant="danger" style={styles.sosActiveCard}>
            <View style={styles.sosCardHeader}>
              <View style={styles.sosPulseBadge}>
                <View style={styles.pulseDot} />
                <Text style={styles.sosCardTitle}>SOS ACTIVE</Text>
              </View>
              <StatusBadge
                label={
                  sosShareId
                    ? sosCloudSynced
                      ? 'GPS LIVE IN CLOUD'
                      : 'GPS QUEUED OFFLINE'
                    : sosLocationError
                    ? 'GPS BLOCKED'
                    : 'STARTING GPS...'
                }
                variant={sosShareId && sosCloudSynced ? 'lime' : sosLocationError ? 'coral' : 'warning'}
              />
            </View>

            {sosShareId && (
              <View style={styles.sessionLinkBox}>
                <View style={styles.sessionLinkMeta}>
                  <Text style={styles.sessionLinkLabel}>LIVE TRACKING LINK</Text>
                  <Text style={styles.sessionIdText}>{buildTrackingUrl(sosShareId)}</Text>
                </View>
                <View style={styles.sessionLinkButtons}>
                  <TouchableOpacity style={styles.miniBtn} onPress={copyTrackingLink}>
                    <Ionicons name="share-outline" size={14} color={Palette.textPrimary} />
                    <Text style={styles.miniBtnText}>Share Link</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.miniBtn, styles.miniBtnPrimary]}
                    onPress={() => router.push({ pathname: '/track', params: { id: sosShareId } })}
                  >
                    <Ionicons name="open-outline" size={14} color={Palette.accentLime} />
                    <Text style={[styles.miniBtnText, { color: Palette.accentLime }]}>Live View</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {sosLocation ? (
              <View style={styles.telemetryStrip}>
                <Ionicons name="navigate-circle" size={18} color={Palette.accentTeal} />
                <Text style={styles.telemetryText}>
                  {sosLocation.latitude.toFixed(5)}, {sosLocation.longitude.toFixed(5)} (±{Math.round(sosLocation.accuracy || 10)}m)
                  {sosLastUpdatedAt ? ` · Updated ${new Date(sosLastUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : ''}
                </Text>
              </View>
            ) : sosLocationError ? (
              <View style={styles.locationWarningBox}>
                <Text style={styles.noContactsWarning}>{sosLocationError}</Text>
                <TouchableOpacity onPress={() => void openAppLocationSettings()} style={styles.settingsRecoverBtn}>
                  <Text style={styles.settingsRecoverText}>Open Settings</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <Text style={styles.acquiringText}>Acquiring GPS location...</Text>
            )}

            {sosLimitation && !sosLocationError && (
              <Text style={styles.limitationNote}>{sosLimitation}</Text>
            )}

            {sosJourney && (
              <View style={styles.sessionLinkBox}>
                <Text style={styles.sessionLinkLabel}>INCLUDED TRIP & VEHICLE DETAILS</Text>
                {sosJourney.destination ? (
                  <Text style={styles.contactDispatchPhone}>Destination: {sosJourney.destination}</Text>
                ) : null}
                {(sosJourney.vehiclePlate || sosJourney.vehicleModel) ? (
                  <Text style={styles.contactDispatchPhone}>
                    Vehicle: {[sosJourney.vehiclePlate, sosJourney.vehicleModel].filter(Boolean).join(' • ')}
                  </Text>
                ) : null}
                {(sosJourney.driverName || sosJourney.driverPhone) ? (
                  <Text style={styles.contactDispatchPhone}>
                    Driver: {[sosJourney.driverName, sosJourney.driverPhone].filter(Boolean).join(' · ')}
                  </Text>
                ) : null}
                {sosJourney.rideReference ? (
                  <Text style={styles.contactDispatchPhone}>Ride Ref: {sosJourney.rideReference}</Text>
                ) : null}
              </View>
            )}

            {/* Selected Contacts & Delivery Status (no unconfirmed/failed badges) */}
            <View style={styles.dispatchChecklist}>
              <Text style={styles.dispatchTitle}>EMERGENCY CONTACTS</Text>
              {filterSelectedContacts(contacts).length > 0 ? (
                filterSelectedContacts(contacts).map((c) => {
                  const rState = sosDispatch?.recipients?.[c.id];
                  const delivered = rState?.status === 'delivered';

                  return (
                    <View key={c.id} style={styles.contactDispatchItem}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.contactDispatchName}>{c.name}</Text>
                        <Text style={styles.contactDispatchPhone}>{c.phone}</Text>
                      </View>
                      {delivered ? (
                        <StatusBadge label="DELIVERED" variant="lime" />
                      ) : null}
                    </View>
                  );
                })
              ) : (
                <Text style={styles.noContactsWarning}>
                  No selected emergency contacts. Open Safe Circle to select contacts for SOS alerts.
                </Text>
              )}

              {(sosDispatch?.overallStatus === 'provider_unconfigured' ||
                sosDispatch?.overallStatus === 'failed' ||
                !isOnline) && (
                <Text style={styles.limitationNote}>
                  {sosDispatch?.overallStatus === 'provider_unconfigured'
                    ? 'Automated SMS backend is not deployed/configured. Tap "Send Manual SMS" below to send the full alert via your device.'
                    : 'Automated SMS delivery unavailable or device is offline. Tap "Send Manual SMS" below to message contacts directly.'}
                </Text>
              )}
            </View>

            {/* Emergency Action Buttons */}
            <View style={styles.sosActionRow}>
              <TacticalButton
                label="Call 112"
                variant="coral"
                icon={<Ionicons name="call" size={16} color="#FFFFFF" />}
                onPress={() => callNumber('112')}
                style={styles.sosActionBtn}
              />
              <TacticalButton
                label="Send Manual SMS"
                variant="secondary"
                icon={<Ionicons name="chatbubble-ellipses" size={16} color={Palette.textPrimary} />}
                onPress={shareCoordinates}
                style={styles.sosActionBtn}
              />
            </View>

            <TacticalButton
              label="Cancel SOS & Stop Sharing"
              variant="ghost"
              icon={<Ionicons name="close-circle-outline" size={16} color={Palette.accentCoral} />}
              onPress={handleDeactivateSOS}
              style={styles.deactivateBtn}
            />
          </GlassCard>
        )}

        {/* Tactile SOS Trigger Hub (hidden while SOS active to avoid oversized red stop button) */}
        {!sosActive && (
          <View style={styles.sosHubSection}>
            <Text style={styles.sosPrompt}>Tap SOS if you need immediate help.</Text>
            <View style={styles.radarOuterRing}>
              <View style={styles.radarMidRing}>
                <TouchableOpacity
                  style={styles.sosButtonCore}
                  onPress={handleStartSOS}
                  activeOpacity={0.88}
                  accessible={true}
                  accessibilityRole="button"
                  accessibilityLabel="Trigger Emergency SOS"
                  accessibilityHint="Starts 5 second emergency countdown with cancellation window"
                >
                  <Ionicons name="shield-sharp" size={42} color={Palette.accentCoral} />
                  <Text style={styles.sosButtonLabel}>SOS</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}

        {/* Quick Tools */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeading}>Quick Tools</Text>
        </View>

        <View style={styles.deckRow}>
          <GlassCard style={styles.deckWidget}>
            <TouchableOpacity onPress={() => router.push('/location')} activeOpacity={0.85} style={styles.widgetTouch}>
              <View style={styles.widgetTop}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentTealSoft }]}>
                  <Ionicons name="navigate" size={20} color={Palette.accentTeal} />
                </View>
                <Ionicons name="chevron-forward" size={16} color={Palette.textMuted} />
              </View>
              <Text style={styles.widgetTitle}>Live GPS</Text>
            </TouchableOpacity>
          </GlassCard>

          <GlassCard style={styles.deckWidget}>
            <TouchableOpacity onPress={() => router.push('/timer')} activeOpacity={0.85} style={styles.widgetTouch}>
              <View style={styles.widgetTop}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentLimeSoft }]}>
                  <Ionicons name="timer" size={20} color={Palette.accentLime} />
                </View>
                <Ionicons name="chevron-forward" size={16} color={Palette.textMuted} />
              </View>
              <Text style={styles.widgetTitle}>Arrival Watch</Text>
            </TouchableOpacity>
          </GlassCard>
        </View>

        <View style={styles.deckRow}>
          <GlassCard style={styles.deckWidget}>
            <TouchableOpacity onPress={() => router.push('/journey')} activeOpacity={0.85} style={styles.widgetTouch}>
              <View style={styles.widgetTop}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentTealSoft }]}>
                  <Ionicons name="car" size={20} color={Palette.accentTeal} />
                </View>
                <Ionicons name="chevron-forward" size={16} color={Palette.textMuted} />
              </View>
              <Text style={styles.widgetTitle}>Journey Mode</Text>
            </TouchableOpacity>
          </GlassCard>

          <GlassCard style={styles.deckWidget}>
            <TouchableOpacity onPress={() => router.push('/fake-call')} activeOpacity={0.85} style={styles.widgetTouch}>
              <View style={styles.widgetTop}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentPeachSoft }]}>
                  <Ionicons name="call" size={20} color={Palette.accentPeachDark} />
                </View>
                <Ionicons name="chevron-forward" size={16} color={Palette.textMuted} />
              </View>
              <Text style={styles.widgetTitle}>Fake Call</Text>
            </TouchableOpacity>
          </GlassCard>
        </View>

        {/* Safety Network */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionHeading}>Safety Network</Text>
        </View>

        <View style={styles.deckRow}>
          <GlassCard style={styles.deckWidget}>
            <TouchableOpacity onPress={() => router.push('/contacts')} activeOpacity={0.85} style={styles.widgetTouch}>
              <View style={styles.widgetTop}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentLimeSoft }]}>
                  <Ionicons name="people" size={20} color={Palette.accentLime} />
                </View>
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{contacts.length}</Text>
                </View>
              </View>
              <Text style={styles.widgetTitle}>Safe Circle</Text>
            </TouchableOpacity>
          </GlassCard>

          <GlassCard style={styles.deckWidget}>
            <TouchableOpacity onPress={() => router.push('/track')} activeOpacity={0.85} style={styles.widgetTouch}>
              <View style={styles.widgetTop}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentTealSoft }]}>
                  <Ionicons name="globe-outline" size={20} color={Palette.accentTeal} />
                </View>
                <Ionicons name="chevron-forward" size={16} color={Palette.textMuted} />
              </View>
              <Text style={styles.widgetTitle}>Live Tracker</Text>
            </TouchableOpacity>
          </GlassCard>
        </View>

        <View style={styles.matrixGrid}>
          <GlassCard style={[styles.matrixCard, styles.matrixCardFull]}>
            <TouchableOpacity
              onPress={() => router.push('/history')}
              activeOpacity={0.85}
              style={styles.hotlinesRow}
            >
              <View style={styles.hotlineLeft}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentLimeSoft }]}>
                  <Ionicons name="shield-checkmark" size={20} color={Palette.accentLime} />
                </View>
                <Text style={styles.matrixTitle}>Quick Status & Vault</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Palette.textSecondary} />
            </TouchableOpacity>
          </GlassCard>

          <GlassCard style={[styles.matrixCard, styles.matrixCardFull]}>
            <TouchableOpacity
              onPress={() => router.push('/nearby')}
              activeOpacity={0.85}
              style={styles.hotlinesRow}
            >
              <View style={styles.hotlineLeft}>
                <View style={[styles.widgetIconOrb, { backgroundColor: Palette.accentCoralSoft }]}>
                  <Ionicons name="location" size={20} color={Palette.accentCoral} />
                </View>
                <Text style={styles.matrixTitle}>Nearby Help</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Palette.textSecondary} />
            </TouchableOpacity>
          </GlassCard>
        </View>
      </ScrollView>

      {/* 5-Second Rapid Countdown Modal */}
      <Modal visible={countingDown} transparent={true} animationType="fade" onRequestClose={handleCancelSOS}>
        <View style={styles.countdownBackdrop}>
          <View style={styles.countdownCard}>
            <Text style={styles.countdownHeadline}>Sending SOS</Text>

            <View style={styles.countdownRing}>
              <Text style={styles.countdownNumber}>{countdown}</Text>
              <Text style={styles.countdownUnit}>SEC</Text>
            </View>

            <TacticalButton
              label="Cancel"
              variant="secondary"
              onPress={handleCancelSOS}
              style={styles.cancelCountdownBtn}
            />

            <TacticalButton
              label="Send Now"
              variant="coral"
              onPress={handleImmediateTrigger}
              style={styles.immediateCountdownBtn}
            />
          </View>
        </View>
      </Modal>

      {/* Emergency Hotlines Modal */}
      <Modal
        visible={emergencyModalVisible}
        transparent={true}
        animationType="slide"
        onRequestClose={() => setEmergencyModalVisible(false)}
      >
        <View style={styles.hotlineModalBackdrop}>
          <View style={styles.hotlineModalSheet}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Emergency Hotlines</Text>
              <TouchableOpacity onPress={() => setEmergencyModalVisible(false)} style={styles.sheetCloseBtn}>
                <Ionicons name="close" size={20} color={Palette.textPrimary} />
              </TouchableOpacity>
            </View>

            <View style={styles.hotlineList}>
              {EMERGENCY_SERVICES.map((svc) => (
                <TouchableOpacity
                  key={svc.number}
                  style={styles.hotlineItem}
                  onPress={() => callNumber(svc.number)}
                  activeOpacity={0.8}
                >
                  <View style={styles.hotlineItemLeft}>
                    <View style={styles.hotlineItemIconOrb}>
                      <Ionicons name={svc.icon as any} size={20} color={Palette.accentLime} />
                    </View>
                    <View>
                      <Text style={styles.hotlineItemName}>{svc.name}</Text>
                      <Text style={styles.hotlineItemDesc}>{svc.desc}</Text>
                    </View>
                  </View>
                  <View style={styles.hotlineDialPill}>
                    <Ionicons name="call" size={13} color="#FFFFFF" />
                    <Text style={styles.hotlineDialText}>{svc.number}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </View>

            <TacticalButton
              label="Close Directory"
              variant="secondary"
              onPress={() => setEmergencyModalVisible(false)}
              style={styles.sheetDoneBtn}
            />
          </View>
        </View>
      </Modal>
    </View>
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
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandLogoImg: {
    width: 28,
    height: 28,
  },
  brandIconOrb: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.accentLimeSoft,
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTitle: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 2.2,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  homeBrandBadge: {
    alignSelf: 'flex-start',
    paddingLeft: 0,
  },
  hotlineQuickBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorialHeader: {
    alignItems: 'flex-start',
    width: '100%',
    marginBottom: Spacing.three,
  },
  kicker: {
    color: Palette.accentLime,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
    marginBottom: 6,
  },
  heroTitle: {
    color: Palette.textPrimary,
    fontSize: 30,
    fontWeight: '800',
    lineHeight: 36,
    letterSpacing: -0.5,
    textAlign: 'left',
    marginBottom: 6,
  },
  heroSubtitle: {
    color: Palette.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },

  // Active Emergency SOS Card
  sosActiveCard: {
    marginBottom: Spacing.four,
  },
  sosCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.three,
  },
  sosPulseBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.accentCoral,
  },
  sosCardTitle: {
    color: Palette.accentCoral,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1,
  },
  sosTimestamp: {
    color: Palette.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  sessionLinkBox: {
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: Spacing.two,
    marginBottom: Spacing.two,
  },
  sessionLinkMeta: {
    marginBottom: 8,
  },
  sessionLinkLabel: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  sessionIdText: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
    marginTop: 2,
  },
  sessionLinkButtons: {
    flexDirection: 'row',
    gap: 8,
  },
  miniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgElevated,
  },
  miniBtnPrimary: {
    backgroundColor: Palette.accentLimeSoft,
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
  },
  miniBtnText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  telemetryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: Spacing.two,
  },
  telemetryText: {
    color: Palette.accentTeal,
    fontSize: 12,
    fontWeight: '600',
  },
  acquiringText: {
    color: Palette.textMuted,
    fontSize: 12,
    marginBottom: Spacing.two,
  },
  locationWarningBox: {
    backgroundColor: 'rgba(217, 119, 6, 0.10)',
    borderWidth: 1,
    borderColor: 'rgba(217, 119, 6, 0.30)',
    borderRadius: Radius.md,
    padding: Spacing.two,
    marginBottom: Spacing.two,
    gap: 8,
  },
  settingsRecoverBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSurface,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  settingsRecoverText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  limitationNote: {
    color: '#B45309',
    fontSize: 11,
    lineHeight: 16,
    marginBottom: Spacing.two,
  },
  dispatchChecklist: {
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: Spacing.two,
    marginBottom: Spacing.three,
  },
  dispatchTitle: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 6,
  },
  contactDispatchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 3,
  },
  contactDispatchName: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  contactDispatchPhone: {
    color: Palette.textMuted,
    fontSize: 12,
  },
  noContactsWarning: {
    color: '#B45309',
    fontSize: 12,
    lineHeight: 18,
  },
  sosActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
  },
  sosActionBtn: {
    flex: 1,
    minHeight: 44,
    paddingVertical: 10,
  },
  deactivateBtn: {
    minHeight: 44,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: Palette.borderCoral,
  },

  // Tactile SOS Trigger Core
  sosHubSection: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: Spacing.four,
  },
  sosPrompt: {
    color: Palette.textSecondary,
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18,
    textAlign: 'center',
    marginBottom: Spacing.three,
  },
  radarOuterRing: {
    width: 210,
    height: 210,
    borderRadius: 105,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    backgroundColor: Palette.accentPeachSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarMidRing: {
    width: 170,
    height: 170,
    borderRadius: 85,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    backgroundColor: Palette.bgSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sosButtonCore: {
    width: 136,
    height: 136,
    borderRadius: 68,
    backgroundColor: Palette.bgElevated,
    borderWidth: 2,
    borderColor: 'rgba(255, 59, 48, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: Palette.accentCoral,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 6,
  },
  sosButtonLabel: {
    color: Palette.accentCoral,
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 2,
    marginTop: 2,
  },
  sosSubLabel: {
    color: Palette.textMuted,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1,
    marginTop: 2,
  },
  sosInstruction: {
    color: Palette.textMuted,
    fontSize: 12,
    textAlign: 'center',
    marginTop: Spacing.two,
    maxWidth: 280,
    lineHeight: 18,
  },

  // Deck Row
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: Spacing.three,
    marginBottom: Spacing.two,
  },
  sectionHeading: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  sectionMeta: {
    color: Palette.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  deckRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 12,
  },
  deckWidget: {
    flex: 1,
    padding: Spacing.three,
  },
  widgetTouch: {
    gap: 12,
  },
  widgetTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  widgetIconOrb: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  widgetTitle: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  widgetDesc: {
    color: Palette.textMuted,
    fontSize: 12,
    lineHeight: 16,
    marginBottom: Spacing.two,
    minHeight: 32,
  },
  widgetFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  widgetActionText: {
    color: Palette.accentTeal,
    fontSize: 12,
    fontWeight: '700',
  },

  // Matrix Grid
  matrixGrid: {
    gap: 12,
  },
  matrixCard: {
    padding: Spacing.three,
  },
  matrixCardFull: {
    width: '100%',
  },
  matrixCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.two,
  },
  countBadge: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: Radius.full,
    backgroundColor: Palette.accentLimeSoft,
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
  },
  countBadgeText: {
    color: Palette.accentLime,
    fontSize: 11,
    fontWeight: '800',
  },
  matrixTitle: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  matrixSubtitle: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  hotlinesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  hotlineLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },

  // Footer Brand
  footerBrand: {
    alignItems: 'center',
    marginTop: Spacing.six,
    marginBottom: Spacing.four,
  },
  footerText: {
    color: Palette.textMuted,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 2,
  },
  footerSub: {
    color: Palette.textMuted,
    fontSize: 11,
    marginTop: 4,
  },

  // Countdown Modal
  countdownBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(25, 28, 33, 0.80)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  countdownCard: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: Palette.bgCard,
    borderRadius: Radius.xl,
    padding: Spacing.four,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Palette.borderCoral,
  },
  countdownBadge: {
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Palette.accentCoralSoft,
    borderWidth: 1,
    borderColor: Palette.borderCoral,
    marginBottom: Spacing.three,
  },
  countdownBadgeText: {
    color: Palette.accentCoral,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  countdownHeadline: {
    color: Palette.textPrimary,
    fontSize: 22,
    fontWeight: '800',
    marginBottom: Spacing.three,
  },
  countdownRing: {
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 3,
    borderColor: Palette.accentCoral,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 59, 48, 0.12)',
    marginBottom: Spacing.three,
  },
  countdownNumber: {
    color: Palette.textPrimary,
    fontSize: 54,
    fontWeight: '900',
    lineHeight: 60,
  },
  countdownUnit: {
    color: Palette.accentCoral,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  countdownWarn: {
    color: Palette.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: Spacing.four,
  },
  cancelCountdownBtn: {
    width: '100%',
    marginBottom: 10,
  },
  immediateCountdownBtn: {
    width: '100%',
  },

  // Hotlines Sheet Modal
  hotlineModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 7, 10, 0.75)',
    justifyContent: 'flex-end',
  },
  hotlineModalSheet: {
    backgroundColor: Palette.bgElevated,
    borderTopLeftRadius: Radius.xl,
    borderTopRightRadius: Radius.xl,
    padding: Spacing.four,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    paddingBottom: Platform.select({ ios: 40, default: 24 }),
  },
  sheetHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: Palette.borderGlass,
    alignSelf: 'center',
    marginBottom: Spacing.three,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  sheetTitle: {
    color: Palette.textPrimary,
    fontSize: 20,
    fontWeight: '800',
  },
  sheetCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.bgSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetDesc: {
    color: Palette.textSecondary,
    fontSize: 13,
    lineHeight: 18,
    marginBottom: Spacing.four,
  },
  hotlineList: {
    gap: 10,
    marginBottom: Spacing.four,
  },
  hotlineItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: Palette.bgSurface,
    borderRadius: Radius.md,
    padding: Spacing.three,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  hotlineItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  hotlineItemIconOrb: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Palette.accentLimeSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hotlineItemName: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  hotlineItemDesc: {
    color: Palette.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  hotlineDialPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Palette.accentLime,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
  },
  hotlineDialText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  sheetDoneBtn: {
    width: '100%',
  },
});