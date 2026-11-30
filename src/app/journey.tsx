import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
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
import * as Location from 'expo-location';
import { useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Ionicons } from '@expo/vector-icons';

import { DarkMapStyle, Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import {
  endJourney,
  getActiveJourney,
  JourneySession,
  markJourneyArrival,
  saveActiveJourney,
  startLiveSharing,
  updateLiveLocation,
} from '@/lib/safety-service';

// Safe platform-aware map loading
let MapViewComponent: any = null;
let MarkerComponent: any = null;
let CircleComponent: any = null;

if (Platform.OS !== 'web') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Maps = require('react-native-maps');
    MapViewComponent = Maps.default;
    MarkerComponent = Maps.Marker;
    CircleComponent = Maps.Circle;
  } catch {
    // Quiet fallback
  }
}

const STORAGE_KEY_CONTACTS = 'safenest_trusted_contacts';
const DURATION_PRESETS = [15, 30, 45, 60, 90];

export default function JourneyScreen() {
  const router = useRouter();

  // Active Journey state
  const [activeJourney, setActiveJourney] = useState<JourneySession | null>(null);
  const [elapsedMinutes, setElapsedMinutes] = useState(0);

  // Form inputs for starting a journey
  const [journeyType, setJourneyType] = useState('Cab Ride (Uber / Ola)');
  const [destination, setDestination] = useState('');
  const [pickup, setPickup] = useState('Current GPS Location');
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [driverName, setDriverName] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');
  const [rideReference, setRideReference] = useState('');
  const [notes, setNotes] = useState('');
  const [starting, setStarting] = useState(false);

  // Live GPS tracking during journey
  const [currentCoords, setCurrentCoords] = useState<{
    latitude: number;
    longitude: number;
    accuracy: number | null;
  } | null>(null);

  const locationWatcherRef = useRef<Location.LocationSubscription | null>(null);
  const shareIdRef = useRef<string | null>(null);

  // Check for existing active journey on load
  useEffect(() => {
    async function init() {
      const existing = await getActiveJourney();
      if (existing) {
        setActiveJourney(existing);
        shareIdRef.current = existing.shareId;
        startLocationStream(existing.shareId);
      }
    }
    void init();

    return () => {
      locationWatcherRef.current?.remove();
    };
  }, []);

  // Elapsed time ticker
  useEffect(() => {
    if (!activeJourney) return;
    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - activeJourney.startedAt) / 60000);
      setElapsedMinutes(elapsed);
    }, 30000);
    return () => clearInterval(interval);
  }, [activeJourney]);

  async function startLocationStream(shareId: string) {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.granted) {
        locationWatcherRef.current?.remove();
        locationWatcherRef.current = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            timeInterval: 4000,
            distanceInterval: 4,
          },
          (next) => {
            const nextCoords = {
              latitude: next.coords.latitude,
              longitude: next.coords.longitude,
              accuracy: next.coords.accuracy,
            };
            setCurrentCoords(nextCoords);
            void updateLiveLocation(shareId, nextCoords);
          }
        );
      }
    } catch {
      // Quiet
    }
  }

  function handleStartJourney() {
    if (!destination.trim()) {
      Alert.alert('Missing Destination', 'Please provide an intended destination or landmark.');
      return;
    }

    Alert.alert(
      'Consent: Start Journey Watch?',
      'SafeNest will initiate high-precision live satellite GPS streaming and prepare an automated tracking dispatch for your Safe Circle.\n\nSharing continues until you manually tap "End Journey".',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Confirm & Share',
          onPress: () => void executeStartJourney(),
        },
      ]
    );
  }

  async function executeStartJourney() {
    setStarting(true);
    try {
      // 1. Capture current location
      let initialCoords = { latitude: 12.9716, longitude: 77.5946, accuracy: 10 };
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        if (perm.granted) {
          const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          initialCoords = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: pos.coords.accuracy ?? 10,
          };
          setCurrentCoords(initialCoords);
        }
      } catch {
        // Fallback
      }

      // 2. Start Firebase Live Sharing
      const noteSummary = `Journey: ${journeyType} to ${destination}${vehiclePlate ? ` [${vehiclePlate}]` : ''}`;
      const { shareId } = await startLiveSharing({
        initialCoords,
        note: noteSummary,
        durationMinutes: durationMinutes * 2,
      });

      shareIdRef.current = shareId;

      // 3. Build & persist journey session
      const newJourney: JourneySession = {
        id: `jn_${Date.now()}`,
        shareId,
        journeyName: journeyType,
        pickup: pickup.trim() || 'Current Location',
        destination: destination.trim(),
        expectedDurationMinutes: durationMinutes,
        driverName: driverName.trim() || undefined,
        vehiclePlate: vehiclePlate.trim().toUpperCase() || undefined,
        vehicleModel: vehicleModel.trim() || undefined,
        rideReference: rideReference.trim() || undefined,
        notes: notes.trim() || undefined,
        startedAt: Date.now(),
        arrivedSafely: false,
        status: 'active',
      };

      await saveActiveJourney(newJourney);
      setActiveJourney(newJourney);

      // 4. Start background GPS stream
      void startLocationStream(shareId);

      // 5. Notify Safe Circle via SMS preview
      void dispatchJourneySMS(newJourney, shareId);

      if (Platform.OS !== 'web') {
        Vibration.vibrate(150);
      }
    } catch {
      Alert.alert('Error', 'Could not initialize Journey Mode session.');
    } finally {
      setStarting(false);
    }
  }

  async function dispatchJourneySMS(journey: JourneySession, shareId: string) {
    const trackingUrl = `https://safenest-98008.firebaseapp.com/track?id=${shareId}`;
    const vehicleInfo = journey.vehiclePlate ? ` Vehicle: ${journey.vehiclePlate} (${journey.vehicleModel || 'Car'})` : '';
    const driverInfo = journey.driverName ? ` Driver: ${journey.driverName}.` : '';

    const text = `SafeNest Journey Sentinel: I am traveling via ${journey.journeyName} to ${journey.destination}.${vehicleInfo}${driverInfo} Track my live route here: ${trackingUrl}`;

    try {
      const savedContacts = await SecureStore.getItemAsync(STORAGE_KEY_CONTACTS);
      if (savedContacts) {
        const parsed = JSON.parse(savedContacts) as { phone: string }[];
        if (parsed.length > 0) {
          const smsUrl = `sms:?body=${encodeURIComponent(text)}`;
          const canOpen = await Linking.canOpenURL(smsUrl);
          if (canOpen) {
            await Linking.openURL(smsUrl);
            return;
          }
        }
      }
      await Share.share({ message: text });
    } catch {
      // Quiet
    }
  }

  function handleConfirmSafeArrival() {
    if (!activeJourney) return;

    Alert.alert(
      'Confirm Safe Arrival? 🏡',
      'This will mark your journey as arrived safely and notify your contacts. Live location sharing will stay active until you manually end it.',
      [
        { text: 'Keep In Transit', style: 'cancel' },
        {
          text: 'I Am Safe Here',
          onPress: async () => {
            await markJourneyArrival(activeJourney.id);
            setActiveJourney((prev) => (prev ? { ...prev, arrivedSafely: true } : null));

            const safeMsg = `SafeNest Alert: I have arrived safely at ${activeJourney.destination}. All good!`;
            void Share.share({ message: safeMsg });

            Alert.alert(
              'Arrival Confirmed 🎉',
              'Your Safe Circle has been alerted. Live stream remains active until you tap "End Journey & Stop Sharing".'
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
      'This will revoke the live satellite link. Your emergency contacts will no longer be able to track your route.',
      [
        { text: 'Keep Tracking', style: 'cancel' },
        {
          text: 'End Journey Now',
          style: 'destructive',
          onPress: async () => {
            locationWatcherRef.current?.remove();
            locationWatcherRef.current = null;
            await endJourney(activeJourney.id);
            setActiveJourney(null);
            shareIdRef.current = null;
            Alert.alert('Journey Closed', 'SafeNest has safely revoked the live tracking stream.');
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

          <View style={styles.brandPill}>
            <View style={styles.brandDot} />
            <Text style={styles.brandText}>SAFENEST</Text>
          </View>

          <StatusBadge
            label={activeJourney ? (activeJourney.arrivedSafely ? 'ARRIVED SAFE' : 'EN ROUTE') : 'STANDBY'}
            variant={activeJourney ? (activeJourney.arrivedSafely ? 'lime' : 'teal') : 'neutral'}
            pulse={Boolean(activeJourney && !activeJourney.arrivedSafely)}
          />
        </View>

        {/* Editorial Heading */}
        <View style={styles.editorialHeader}>
          <Text style={styles.kicker}>TRANSIT SECURITY PROTOCOL</Text>
          <Text style={styles.heading}>Journey Mode.</Text>
          <Text style={styles.subheading}>
            Log your cab, auto, or solo trip details. Stream live GPS to your safe circle with vehicle verification and safe arrival sentinel.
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
                    {activeJourney.arrivedSafely ? 'SAFE ARRIVAL CONFIRMED' : 'ACTIVE JOURNEY STREAM'}
                  </Text>
                </View>
                <Text style={styles.elapsedText}>{elapsedMinutes}m elapsed</Text>
              </View>

              <Text style={styles.destHeadline}>{activeJourney.destination}</Text>
              <Text style={styles.pickupSubline}>From: {activeJourney.pickup}</Text>

              {/* Vehicle Badge Pill */}
              {activeJourney.vehiclePlate && (
                <View style={styles.vehicleBadgeCard}>
                  <Ionicons name="car" size={16} color={Palette.accentTeal} />
                  <Text style={styles.vehiclePlateText}>{activeJourney.vehiclePlate}</Text>
                  {activeJourney.vehicleModel && (
                    <Text style={styles.vehicleModelText}>• {activeJourney.vehicleModel}</Text>
                  )}
                  {activeJourney.driverName && (
                    <Text style={styles.driverNameText}>• Driver: {activeJourney.driverName}</Text>
                  )}
                </View>
              )}

              {/* Map Preview */}
              <View style={styles.mapWrap}>
                {Platform.OS !== 'web' && MapViewComponent && currentCoords ? (
                  <MapViewComponent
                    style={styles.map}
                    customMapStyle={DarkMapStyle}
                    initialRegion={{
                      latitude: currentCoords.latitude,
                      longitude: currentCoords.longitude,
                      latitudeDelta: 0.02,
                      longitudeDelta: 0.02,
                    }}
                  >
                    {CircleComponent && (
                      <CircleComponent
                        center={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                        radius={60}
                        fillColor="rgba(13, 148, 136, 0.2)"
                        strokeColor="rgba(13, 148, 136, 0.6)"
                        strokeWidth={2}
                      />
                    )}
                    {MarkerComponent && (
                      <MarkerComponent
                        coordinate={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                        title="Your Journey Location"
                      />
                    )}
                  </MapViewComponent>
                ) : (
                  <View style={styles.radarBox}>
                    <Ionicons name="navigate" size={24} color={Palette.accentTeal} />
                    <Text style={styles.radarText}>Real-Time Telemetry Broadcasting</Text>
                    {currentCoords && (
                      <Text style={styles.radarCoords}>
                        {currentCoords.latitude.toFixed(5)}, {currentCoords.longitude.toFixed(5)}
                      </Text>
                    )}
                  </View>
                )}
              </View>

              {/* Safe Arrival & SOS Action Stack */}
              {!activeJourney.arrivedSafely ? (
                <TacticalButton
                  label="✓ I Have Arrived Safely"
                  variant="primary"
                  icon={<Ionicons name="shield-checkmark" size={16} color="#FFFFFF" />}
                  onPress={handleConfirmSafeArrival}
                  style={styles.safeArrivalBtn}
                />
              ) : (
                <View style={styles.arrivedBanner}>
                  <Ionicons name="checkmark-circle" size={18} color={Palette.accentLime} />
                  <Text style={styles.arrivedBannerText}>Safe Arrival Logged • Contacts Notified</Text>
                </View>
              )}

              <View style={styles.activeBtnRow}>
                <TacticalButton
                  label="🚨 Ride SOS"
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
              <Text style={styles.sectionLabel}>JOURNEY TYPE</Text>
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

            {/* Destination & Pickup Card */}
            <GlassCard variant="elevated" style={styles.formCard}>
              <Text style={styles.formCardTitle}>DESTINATION & ROUTE</Text>

              <View style={styles.inputWrapper}>
                <Ionicons name="location" size={16} color={Palette.accentCoral} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Where are you heading? (e.g. Home, Koramangala)"
                  placeholderTextColor={Palette.textMuted}
                  value={destination}
                  onChangeText={setDestination}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="radio-button-on" size={16} color={Palette.accentTeal} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Starting point (defaults to Current Location)"
                  placeholderTextColor={Palette.textMuted}
                  value={pickup}
                  onChangeText={setPickup}
                />
              </View>

              {/* Duration Presets */}
              <Text style={styles.durationLabel}>EXPECTED TRAVEL DURATION</Text>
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
            </GlassCard>

            {/* Vehicle & Driver Verification Card */}
            <GlassCard variant="default" style={styles.formCard}>
              <Text style={styles.formCardTitle}>CAB / DRIVER DETAILS (OPTIONAL)</Text>
              <Text style={styles.formCardDesc}>
                Record license plate and driver info before boarding. Dispatched to your safe circle.
              </Text>

              <View style={styles.inputWrapper}>
                <Ionicons name="barcode-outline" size={16} color={Palette.accentTeal} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Vehicle Plate (e.g. KA-01-AB-1234)"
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
                  placeholder="Driver Name (e.g. Ramesh)"
                  placeholderTextColor={Palette.textMuted}
                  value={driverName}
                  onChangeText={setDriverName}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="car-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Car Model (e.g. White Swift Dzire)"
                  placeholderTextColor={Palette.textMuted}
                  value={vehicleModel}
                  onChangeText={setVehicleModel}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="document-text-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Booking Ref (e.g. CRN-98214)"
                  placeholderTextColor={Palette.textMuted}
                  value={rideReference}
                  onChangeText={setRideReference}
                />
              </View>

              <View style={styles.inputWrapper}>
                <Ionicons name="chatbox-ellipses-outline" size={16} color={Palette.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  placeholder="Trip Notes (e.g. Driver wearing blue mask)"
                  placeholderTextColor={Palette.textMuted}
                  value={notes}
                  onChangeText={setNotes}
                />
              </View>
            </GlassCard>

            {/* Engage Button */}
            <TacticalButton
              label={starting ? 'Engaging Live Stream...' : 'Engage Journey Sentinel'}
              variant="primary"
              icon={<Ionicons name="navigate" size={16} color="#FFFFFF" />}
              onPress={handleStartJourney}
              loading={starting}
              style={styles.startBtn}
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
    height: 170,
    borderRadius: Radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    marginBottom: Spacing.three,
    backgroundColor: Palette.bgSecondary,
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
});
