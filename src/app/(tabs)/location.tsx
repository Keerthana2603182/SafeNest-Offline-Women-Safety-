import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { DarkMapStyle, Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { SafeNestBrandBadge } from '@/components/ui/safenest-brand';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import {
  getUnifiedTrackingStatus,
  openAppLocationSettings,
  startUnifiedTracking,
  stopUnifiedTracking,
  subscribeToLocationUpdates,
} from '@/lib/location-tracking';
import {
  getActiveShareId,
  startLiveSharing,
  stopLiveSharing,
  subscribeToConnectionStatus,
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

type ExtendedCoordinates = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  altitude?: number | null;
  speed?: number | null;
  heading?: number | null;
};

export default function LocationScreen() {
  const router = useRouter();
  const [position, setPosition] = useState<ExtendedCoordinates | null>(null);
  const [tracking, setTracking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const [sharingLoading, setSharingLoading] = useState(false);
  const [backgroundActive, setBackgroundActive] = useState(false);
  const [trackingLimitation, setTrackingLimitation] = useState<string | null>(null);

  const locationUnsubRef = useRef<(() => void) | null>(null);
  const activeShareIdRef = useRef<string | null>(null);

  // Monitor online / offline status and sync with unified tracking state
  useEffect(() => {
    const unsubscribe = subscribeToConnectionStatus((online) => {
      setIsOnline(online);
    });

    getActiveShareId().then((id) => {
      setActiveShareId(id);
      activeShareIdRef.current = id;
    });

    void getUnifiedTrackingStatus().then((status) => {
      if (status.isTracking) {
        setTracking(true);
        setBackgroundActive(status.backgroundActive);
        if (status.latestCoords) {
          setPosition(status.latestCoords);
          setLastUpdated(new Date(status.latestCoords.timestamp ?? Date.now()).toLocaleTimeString());
        }
        if (!status.backgroundActive) {
          setTrackingLimitation(
            'Background location ("Allow all the time") is disabled — GPS pauses if you leave the app.'
          );
        }
      }
    });

    locationUnsubRef.current = subscribeToLocationUpdates((next) => {
      setPosition(next);
      setLastUpdated(new Date(next.timestamp ?? Date.now()).toLocaleTimeString());
    });

    return () => {
      unsubscribe();
      locationUnsubRef.current?.();
      locationUnsubRef.current = null;
    };
  }, []);

  async function startTracking(promptForBackground = true) {
    if (loading || tracking) return;

    setLoading(true);
    try {
      const result = await startUnifiedTracking('live_gps', {
        featureName: 'Live GPS Tracking',
        promptForBackground,
      });

      if (!result.started || !result.coords) {
        setTracking(false);
        setBackgroundActive(false);
        setTrackingLimitation(result.limitationMessage);
        return;
      }

      setPosition(result.coords);
      setLastUpdated(new Date().toLocaleTimeString());
      setTracking(true);
      setBackgroundActive(result.backgroundActive);
      setTrackingLimitation(result.limitationMessage);
    } finally {
      setLoading(false);
    }
  }

  async function stopTracking() {
    await stopUnifiedTracking('live_gps');
    setTracking(false);
    setBackgroundActive(false);
    setTrackingLimitation(null);
  }

  // Start live location sharing to Firebase with explicit user consent
  function handleStartLiveSharing() {
    if (!position) {
      Alert.alert('Acquiring GPS', 'Start GPS tracking first to get your initial position.');
      return;
    }

    Alert.alert(
      'Consent: Share Live Location?',
      'SafeNest will securely broadcast your real-time GPS coordinates, speed, and accuracy to emergency contacts who receive your link.\n\n• Continuous live streaming while active.\n• You can revoke sharing at any moment.\n\nDo you consent to begin live sharing?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Consent & Share',
          onPress: () => void executeLiveSharing(),
        },
      ]
    );
  }

  async function executeLiveSharing() {
    if (!position) return;
    setSharingLoading(true);
    try {
      const { shareId, cloudSynced } = await startLiveSharing({
        initialCoords: position,
        note: 'Live Journey Sharing',
        durationMinutes: 60,
        consumer: 'live_gps',
      });

      setActiveShareId(shareId);
      activeShareIdRef.current = shareId;

      // Auto start unified tracking if not already streaming
      if (!tracking) {
        void startTracking(true);
      }

      if (cloudSynced && isOnline) {
        Alert.alert(
          'Live Sharing Active! 🛰️',
          `Your real-time GPS stream is live on the cloud.\nTracking ID: ${shareId}\nEmergency contacts can track you live.`,
          [
            { text: 'OK' },
            {
              text: 'View Track Portal',
              onPress: () => router.push({ pathname: '/track', params: { id: shareId } }),
            },
          ]
        );
      } else {
        Alert.alert(
          'Offline Mode — Session Saved Locally 🟠',
          `You are currently offline. Tracking session ${shareId} is stored locally on this device.\n\nCoordinates will stream to contacts as soon as your internet connection is restored.`,
          [
            { text: 'OK' },
            {
              text: 'View Local Portal',
              onPress: () => router.push({ pathname: '/track', params: { id: shareId } }),
            },
          ]
        );
      }
    } catch {
      Alert.alert('Error', 'Could not initiate live sharing. Operating in local mode.');
    } finally {
      setSharingLoading(false);
    }
  }

  // Stop & Revoke live location sharing
  async function handleStopLiveSharing() {
    if (!activeShareId) return;

    Alert.alert(
      'Revoke Live Location Sharing?',
      'Emergency contacts will no longer be able to see your live position.',
      [
        { text: 'Keep Sharing', style: 'cancel' },
        {
          text: 'Revoke Now',
          style: 'destructive',
          onPress: async () => {
            const idToStop = activeShareId;
            setActiveShareId(null);
            activeShareIdRef.current = null;
            await stopLiveSharing(idToStop, 'revoked');
            await stopTracking();
            Alert.alert('Sharing Revoked', 'Live location link has been securely deactivated.');
          },
        },
      ]
    );
  }

  async function openInMaps() {
    if (!position) {
      Alert.alert('No Position', 'Start GPS tracking first to get your current coordinates.');
      return;
    }

    const geoUrl = `geo:${position.latitude},${position.longitude}?q=${position.latitude},${position.longitude}(SafeNest+Location)`;
    const webUrl = `https://www.google.com/maps/search/?api=1&query=${position.latitude},${position.longitude}`;

    try {
      if (Platform.OS === 'android') {
        const canOpenGeo = await Linking.canOpenURL(geoUrl);
        if (canOpenGeo) {
          await Linking.openURL(geoUrl);
          return;
        }
      }
      await Linking.openURL(webUrl);
    } catch {
      Alert.alert('Unable to open Maps', 'Please verify your internet connection or browser settings.');
    }
  }

  function copyCoordinates() {
    if (!position) {
      Alert.alert('No Position', 'Acquire GPS coordinates first.');
      return;
    }
    const text = `Lat: ${position.latitude.toFixed(6)}, Long: ${position.longitude.toFixed(6)} (±${Math.round(position.accuracy || 10)}m)`;
    void Share.share({ message: text });
  }

  async function shareLocation() {
    if (!position) {
      Alert.alert('No Position', 'Start GPS tracking first to capture your location.');
      return;
    }

    const trackLink = activeShareId ? `\nLive Tracker: https://safenest-98008.firebaseapp.com/track?id=${activeShareId}` : '';
    const mapUrl = `https://maps.google.com/?q=${position.latitude},${position.longitude}`;
    const message = `My SafeNest coordinates: Lat ${position.latitude.toFixed(5)}, Long ${position.longitude.toFixed(5)} (±${Math.round(position.accuracy || 10)}m).${trackLink}\nGoogle Maps: ${mapUrl}`;
    const smsUrl = `sms:?body=${encodeURIComponent(message)}`;

    try {
      await Linking.openURL(smsUrl);
    } catch {
      try {
        await Share.share({ message });
      } catch {
        Alert.alert('Location Coordinates', message);
      }
    }
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      {/* Navigation & Status Header */}
      <View style={styles.topNav}>
        <View style={styles.brandRow}>
          {router.canGoBack() && (
            <TouchableOpacity
              style={styles.backBtn}
              onPress={() => router.back()}
              accessible={true}
              accessibilityRole="button"
              accessibilityLabel="Go back"
            >
              <Ionicons name="chevron-back" size={16} color={Palette.textPrimary} />
            </TouchableOpacity>
          )}
          <SafeNestBrandBadge variant="header" label="SafeNest" logoSize={24} />
        </View>

        <View style={styles.statusPillsRow}>
          <StatusBadge
            label={isOnline ? 'Online' : 'Offline'}
            variant={isOnline ? 'teal' : 'warning'}
          />
          <StatusBadge
            label={tracking ? 'Tracking' : 'Standby'}
            variant={tracking ? 'lime' : 'neutral'}
            pulse={tracking}
          />
        </View>
      </View>

      {/* Top-Left Screen Heading */}
      <View style={styles.editorialHeader}>
        <Text style={styles.heading}>Live GPS</Text>
      </View>

      {/* Essential Limitation / Offline Notice */}
      {(trackingLimitation || !isOnline) && (
        <GlassCard style={styles.limitationCard}>
          {trackingLimitation && (
            <View style={styles.limitationRow}>
              <Ionicons name="information-circle" size={16} color="#B45309" />
              <Text style={styles.limitationText}>{trackingLimitation}</Text>
              <TouchableOpacity onPress={() => void openAppLocationSettings()} style={styles.limitationBtn}>
                <Text style={styles.limitationBtnText}>Settings</Text>
              </TouchableOpacity>
            </View>
          )}
          {!isOnline && (
            <View style={styles.limitationRow}>
              <Ionicons name="cloud-offline" size={16} color="#B45309" />
              <Text style={styles.limitationText}>
                Offline — updates will sync automatically when connected.
              </Text>
            </View>
          )}
        </GlassCard>
      )}

      {/* Map Hero */}
      <View style={styles.mapContainer}>
        {Platform.OS !== 'web' && MapViewComponent && position ? (
          <MapViewComponent
            style={styles.mapView}
            customMapStyle={DarkMapStyle}
            initialRegion={{
              latitude: position.latitude,
              longitude: position.longitude,
              latitudeDelta: 0.01,
              longitudeDelta: 0.01,
            }}
            region={{
              latitude: position.latitude,
              longitude: position.longitude,
              latitudeDelta: 0.008,
              longitudeDelta: 0.008,
            }}
          >
            {CircleComponent && (
              <CircleComponent
                center={{ latitude: position.latitude, longitude: position.longitude }}
                radius={Math.max(15, position.accuracy || 20)}
                fillColor="rgba(13, 148, 136, 0.14)"
                strokeColor="rgba(13, 148, 136, 0.45)"
                strokeWidth={1.5}
              />
            )}
            {MarkerComponent && (
              <MarkerComponent
                coordinate={{ latitude: position.latitude, longitude: position.longitude }}
                title="Your Location"
                description={`Accuracy: ±${Math.round(position.accuracy || 10)}m`}
              >
                <View style={styles.customPin}>
                  <View style={styles.pinOuterPulse} />
                  <View style={styles.pinInnerCore} />
                </View>
              </MarkerComponent>
            )}
          </MapViewComponent>
        ) : (
          <View style={styles.radarScreen}>
            <View style={styles.radarRing1}>
              <View style={styles.radarRing2}>
                <View style={styles.radarCenterPin}>
                  <Ionicons name="navigate" size={24} color={Palette.accentTeal} />
                </View>
              </View>
            </View>
            <Text style={styles.radarStatus}>
              {tracking ? 'GPS Active' : 'GPS Standby'}
            </Text>
            {position && (
              <Text style={styles.radarCoords}>
                {position.latitude.toFixed(5)}, {position.longitude.toFixed(5)}
              </Text>
            )}
          </View>
        )}

        {/* Floating Map Status & Quick Actions */}
        <View style={styles.floatingOverlayTop}>
          <View style={styles.overlayPill}>
            <Ionicons name="radio" size={12} color={tracking ? Palette.accentLime : Palette.textMuted} />
            <Text style={styles.overlayPillText}>
              {tracking ? 'Live' : 'Ready'}
              {position?.accuracy ? ` · ±${Math.round(position.accuracy)}m` : ''}
            </Text>
          </View>
          {lastUpdated && (
            <View style={styles.overlayPill}>
              <Text style={styles.overlayPillText}>Updated {lastUpdated}</Text>
            </View>
          )}
        </View>

        <View style={styles.floatingOverlayBottom}>
          <TouchableOpacity style={styles.mapActionIcon} onPress={openInMaps} accessibilityLabel="Open in Maps">
            <Ionicons name="map-outline" size={16} color={Palette.textPrimary} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.mapActionIcon} onPress={copyCoordinates} accessibilityLabel="Copy Coordinates">
            <Ionicons name="copy-outline" size={16} color={Palette.textPrimary} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Essential GPS & Sharing Controls */}
      <View style={styles.controlsRow}>
        <TacticalButton
          label={tracking ? 'Pause GPS' : 'Start GPS'}
          variant={tracking ? 'secondary' : 'primary'}
          icon={<Ionicons name={tracking ? 'pause' : 'play'} size={16} color={tracking ? Palette.textPrimary : '#FFFFFF'} />}
          onPress={tracking ? () => void stopTracking() : () => void startTracking(true)}
          loading={loading}
          style={styles.secondaryControlBtn}
        />
        <TacticalButton
          label={activeShareId ? 'Stop Sharing' : 'Share Live Location'}
          variant={activeShareId ? 'coral' : 'glass'}
          icon={<Ionicons name={activeShareId ? 'stop-circle-outline' : 'share-social-outline'} size={16} color={activeShareId ? '#FFFFFF' : Palette.accentTeal} />}
          onPress={activeShareId ? () => void handleStopLiveSharing() : handleStartLiveSharing}
          loading={sharingLoading}
          style={styles.primaryControlBtn}
        />
      </View>

      {tracking && (
        <Text style={styles.modeCaption}>
          {backgroundActive
            ? 'Background location active.'
            : 'Keep app open unless "Allow all the time" is enabled.'}
        </Text>
      )}

      {/* Active Live Sharing Card */}
      {activeShareId && (
        <GlassCard variant="active" style={styles.activeShareCard}>
          <View style={styles.activeShareHeader}>
            <View style={styles.activeSharePill}>
              <View style={styles.liveDot} />
              <Text style={styles.activeShareTitle}>LIVE SHARING ACTIVE</Text>
            </View>
            <TouchableOpacity onPress={handleStopLiveSharing} style={styles.revokeBtn}>
              <Text style={styles.revokeText}>Stop Sharing</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.activeShareSub}>
            Share ID: <Text style={styles.monoText}>{activeShareId}</Text>
          </Text>

          <View style={styles.shareActions}>
            <TacticalButton
              label="Open Live View"
              variant="primary"
              icon={<Ionicons name="open-outline" size={16} color="#FFFFFF" />}
              onPress={() => router.push({ pathname: '/track', params: { id: activeShareId } })}
              style={styles.shareActionBtn}
            />
            <TacticalButton
              label="Send Link"
              variant="secondary"
              icon={<Ionicons name="share-social-outline" size={16} color={Palette.textPrimary} />}
              onPress={shareLocation}
              style={styles.shareActionBtn}
            />
          </View>
        </GlassCard>
      )}

      {/* Concise Status Summary */}
      <View style={styles.telemetryGrid}>
        <GlassCard style={styles.telemetryCard}>
          <Text style={styles.chipLabel}>STATUS</Text>
          <Text style={[styles.chipValue, { color: tracking ? Palette.accentLime : Palette.textPrimary }]}>
            {tracking ? (backgroundActive ? 'Background' : 'Active') : position ? 'Ready' : 'Waiting'}
          </Text>
        </GlassCard>

        <GlassCard style={styles.telemetryCard}>
          <Text style={styles.chipLabel}>ACCURACY</Text>
          <Text style={[styles.chipValue, { color: Palette.accentTeal }]}>
            {position?.accuracy ? `±${Math.round(position.accuracy)}m` : '—'}
          </Text>
        </GlassCard>

        <GlassCard style={styles.telemetryCard}>
          <Text style={styles.chipLabel}>LAST UPDATE</Text>
          <Text style={styles.chipValue}>{lastUpdated || '—'}</Text>
        </GlassCard>

        <GlassCard style={styles.telemetryCard}>
          <Text style={styles.chipLabel}>COORDINATES</Text>
          <Text style={styles.chipValue} numberOfLines={1}>
            {position ? `${position.latitude.toFixed(4)}, ${position.longitude.toFixed(4)}` : '—'}
          </Text>
        </GlassCard>
      </View>

      {/* Quick Actions */}
      <View style={styles.actionPillRow}>
        <TouchableOpacity style={styles.pillAction} onPress={openInMaps}>
          <Ionicons name="open-outline" size={15} color={Palette.accentLime} />
          <Text style={styles.pillActionText}>Open Maps</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.pillAction} onPress={copyCoordinates}>
          <Ionicons name="copy-outline" size={15} color={Palette.accentTeal} />
          <Text style={styles.pillActionText}>Copy Coordinates</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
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
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandOrb: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: Palette.accentTealSoft,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTitle: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  backBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
    flexShrink: 1,
  },
  editorialHeader: {
    alignItems: 'flex-start',
    width: '100%',
    marginBottom: Spacing.three,
  },
  kicker: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
    marginBottom: 6,
  },
  heading: {
    color: Palette.textPrimary,
    fontSize: 30,
    fontWeight: '800',
    lineHeight: 36,
    letterSpacing: -0.5,
    textAlign: 'left',
  },
  subheading: {
    color: Palette.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },

  limitationCard: {
    marginBottom: Spacing.three,
    backgroundColor: 'rgba(217, 119, 6, 0.08)',
    borderColor: 'rgba(217, 119, 6, 0.28)',
    gap: 8,
  },
  limitationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  limitationText: {
    flex: 1,
    color: '#92400E',
    fontSize: 12,
    lineHeight: 16,
  },
  limitationBtn: {
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSurface,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  limitationBtnText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  modeCaption: {
    color: Palette.textSecondary,
    fontSize: 11,
    textAlign: 'center',
    marginTop: -Spacing.two,
    marginBottom: Spacing.three,
  },
  // Active Share Banner
  activeShareCard: {
    marginBottom: Spacing.four,
  },
  activeShareHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.two,
  },
  activeSharePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.accentTeal,
  },
  activeShareTitle: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
  },
  revokeBtn: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: Radius.sm,
    backgroundColor: Palette.accentCoralSoft,
  },
  revokeText: {
    color: Palette.accentCoral,
    fontSize: 11,
    fontWeight: '700',
  },
  activeShareSub: {
    color: Palette.textSecondary,
    fontSize: 12,
    marginBottom: 4,
  },
  monoText: {
    color: Palette.textPrimary,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  activeShareDesc: {
    color: Palette.textMuted,
    fontSize: 12,
    lineHeight: 16,
    marginBottom: Spacing.three,
  },
  shareActions: {
    flexDirection: 'row',
    gap: 10,
  },
  shareActionBtn: {
    flex: 1,
    minHeight: 44,
    paddingVertical: 10,
  },

  // MAP-FIRST CONTAINER
  mapContainer: {
    width: '100%',
    height: 360,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    backgroundColor: Palette.bgSecondary,
    marginBottom: Spacing.four,
    position: 'relative',
  },
  mapView: {
    width: '100%',
    height: '100%',
  },
  customPin: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinOuterPulse: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(13, 148, 136, 0.28)',
    position: 'absolute',
  },
  pinInnerCore: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: Palette.accentTeal,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },

  // Radar Fallback Screen
  radarScreen: {
    flex: 1,
    backgroundColor: Palette.bgSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarRing1: {
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarRing2: {
    width: 90,
    height: 90,
    borderRadius: 45,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.40)',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(13, 148, 136, 0.06)',
  },
  radarCenterPin: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: Palette.accentTealSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarStatus: {
    color: Palette.accentTeal,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginTop: Spacing.three,
  },
  radarCoords: {
    color: Palette.textMuted,
    fontSize: 12,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
    marginTop: 4,
  },

  // Overlays
  floatingOverlayTop: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  overlayPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(10, 12, 16, 0.82)',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  overlayPillText: {
    color: Palette.textPrimary,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  floatingOverlayBottom: {
    position: 'absolute',
    bottom: 12,
    right: 12,
    flexDirection: 'row',
    gap: 8,
  },
  mapActionIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(10, 12, 16, 0.88)',
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Controls Row
  controlsRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: Spacing.four,
  },
  primaryControlBtn: {
    flex: 1.3,
  },
  secondaryControlBtn: {
    flex: 1,
  },

  // Telemetry Grid
  telemetryGridHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.two,
  },
  gridSectionTitle: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  gridSectionMeta: {
    color: Palette.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  telemetryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: Spacing.four,
  },
  telemetryCard: {
    width: '48.5%',
    padding: Spacing.three,
  },
  chipLabel: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 4,
  },
  chipValue: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },

  // Action Pills
  actionPillRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: Spacing.four,
  },
  pillAction: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgCard,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  pillActionText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
});
