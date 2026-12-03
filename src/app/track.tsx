import React, { useEffect, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { DarkMapStyle, Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { SafeNestBrandBadge } from '@/components/ui/safenest-brand';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDistanceMeters, formatDurationSeconds } from '@/lib/route-deviation';
import { LiveShareSession, subscribeToLiveLocation } from '@/lib/safety-service';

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

export default function LiveTrackingViewerScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const initialId = params.id ? String(params.id) : '';
  const [shareIdInput, setShareIdInput] = useState(initialId);
  const [activeShareId, setActiveShareId] = useState(initialId);
  const [session, setSession] = useState<LiveShareSession | null>(null);
  const [loading, setLoading] = useState(Boolean(initialId));
  const [secondsAgo, setSecondsAgo] = useState(0);
  const [inputFocused, setInputFocused] = useState(false);

  useEffect(() => {
    const id = activeShareId.trim();
    if (!id) return;

    const unsubscribe = subscribeToLiveLocation(id, (data) => {
      setSession(data);
      setLoading(false);
      setSecondsAgo(0);
    });

    return () => { unsubscribe(); };
  }, [activeShareId]);

  // Seconds ago ticker
  useEffect(() => {
    const interval = setInterval(() => {
      if (session?.updatedAt) {
        const diff = Math.max(0, Math.floor((Date.now() - session.updatedAt) / 1000));
        setSecondsAgo(diff);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [session]);

  function handleSearch() {
    const cleanId = shareIdInput.trim();
    if (!cleanId) {
      Alert.alert('Missing ID', 'Please enter a valid SafeNest tracking session ID.');
      return;
    }
    setSession(null);
    setLoading(true);
    setActiveShareId(cleanId);
  }

  async function openDirections() {
    if (!session) return;
    const url = `https://www.google.com/maps/dir/?api=1&destination=${session.latitude},${session.longitude}`;
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Maps Unavailable', 'Could not launch map directions.');
    }
  }

  async function callEmergency() {
    const url = 'tel:112';
    try {
      const canCall = await Linking.canOpenURL(url);
      if (canCall) {
        await Linking.openURL(url);
      } else {
        Alert.alert('Emergency Helpline', 'Dial 112 on your device.');
      }
    } catch {
      Alert.alert('Emergency Helpline', 'Dial 112 on your device.');
    }
  }

  const isSOS = session?.status === 'sos';
  const isActive = session?.status === 'active';
  const isRevoked = session?.status === 'revoked';

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      {/* ── Header Bar ── */}
      <View style={styles.headerBar}>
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
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={18} color={Palette.textPrimary} />
        </TouchableOpacity>

        <SafeNestBrandBadge />

        <StatusBadge
          label={
            isSOS ? 'SOS' :
            isActive ? 'LIVE' :
            isRevoked ? 'REVOKED' :
            'READY'
          }
          variant={isSOS ? 'coral' : isActive ? 'teal' : 'neutral'}
          pulse={isSOS || isActive}
        />
      </View>

      {/* ── Hero Header ── */}
      <View style={styles.heroSection}>
        <View style={styles.heroIconWrap}>
          <Ionicons name="radio-outline" size={28} color={Palette.accentTeal} />
        </View>
        <Text style={styles.heroKicker}>TELEMETRY STREAM PORTAL</Text>
        <Text style={styles.heroTitle}>Live{'\n'}Contact{'\n'}Tracker.</Text>
        <Text style={styles.heroSubtitle}>
          Real-time GPS monitoring for emergency safe circles. Coordinates stream live across all devices.
        </Text>
      </View>

      {/* ── Divider ── */}
      <View style={styles.divider} />

      {/* ── Session ID Input Card ── */}
      <View style={styles.inputSection}>
        <Text style={styles.inputSectionLabel}>TRACKING SESSION ID</Text>
        <View style={[styles.inputRow, inputFocused && styles.inputRowFocused]}>
          <Ionicons name="key-outline" size={16} color={inputFocused ? Palette.accentTeal : Palette.textMuted} style={styles.inputIcon} />
          <TextInput
            style={styles.textInput}
            placeholder="e.g. sn_a1b2c3d4"
            placeholderTextColor={Palette.textMuted}
            value={shareIdInput}
            onChangeText={setShareIdInput}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={handleSearch}
          />
          {shareIdInput.length > 0 && (
            <TouchableOpacity onPress={() => setShareIdInput('')} style={styles.clearBtn}>
              <Ionicons name="close-circle" size={16} color={Palette.textMuted} />
            </TouchableOpacity>
          )}
        </View>
        <TouchableOpacity style={styles.connectBtn} onPress={handleSearch} activeOpacity={0.82}>
          <Ionicons name="navigate" size={16} color="#FFFFFF" />
          <Text style={styles.connectBtnText}>Connect to Stream</Text>
        </TouchableOpacity>
      </View>

      {/* ── Main Content Area ── */}

      {loading ? (
        /* Loading State */
        <GlassCard style={styles.loadingCard}>
          <View style={styles.loadingOrb}>
            <Ionicons name="sync" size={28} color={Palette.accentTeal} />
          </View>
          <Text style={styles.loadingTitle}>Connecting to Stream</Text>
          <Text style={styles.loadingDesc}>Establishing satellite link to live telemetry feed…</Text>
          <View style={styles.loadingPulseRow}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={[styles.loadingPulseDot, { opacity: 0.3 + i * 0.3 }]} />
            ))}
          </View>
        </GlassCard>

      ) : isRevoked ? (
        /* Revoked State */
        <View style={styles.revokedContainer}>
          <View style={styles.revokedIconWrap}>
            <Ionicons name="lock-closed" size={32} color={Palette.accentCoral} />
          </View>
          <Text style={styles.revokedHeadline}>Session Terminated</Text>
          <Text style={styles.revokedUser}>{session?.userName} ended location sharing</Text>

          <View style={styles.revokedInfoBox}>
            <View style={styles.revokedInfoRow}>
              <Ionicons name="wifi-outline" size={14} color={Palette.textMuted} />
              <Text style={styles.revokedInfoText}>GPS stream broadcast terminated</Text>
            </View>
            <View style={styles.revokedInfoRow}>
              <Ionicons name="shield-outline" size={14} color={Palette.textMuted} />
              <Text style={styles.revokedInfoText}>Coordinate data purged for privacy</Text>
            </View>
            <View style={styles.revokedInfoRow}>
              <Ionicons name="time-outline" size={14} color={Palette.textMuted} />
              <Text style={styles.revokedInfoText}>
                Ended at {session?.updatedAt ? new Date(session.updatedAt).toLocaleTimeString() : '—'}
              </Text>
            </View>
          </View>

          <TouchableOpacity style={styles.returnBtn} onPress={() => router.replace('/')} activeOpacity={0.82}>
            <Ionicons name="home-outline" size={16} color={Palette.textPrimary} />
            <Text style={styles.returnBtnText}>Return to Dashboard</Text>
          </TouchableOpacity>
        </View>

      ) : session ? (
        /* Active Session */
        <View style={styles.activeSection}>

          {/* Status Banner */}
          <View style={[styles.statusBanner, { borderColor: isSOS ? Palette.borderCoral : Palette.accentTealGlow }]}>
            <View style={styles.statusBannerLeft}>
              <View style={[styles.statusLiveDot, { backgroundColor: isSOS ? Palette.accentCoral : Palette.accentTeal }]} />
              <View>
                <Text style={[styles.statusBannerTitle, { color: isSOS ? Palette.accentCoral : Palette.accentTeal }]}>
                  {isSOS ? '🚨 EMERGENCY SOS ACTIVE' : '🛰️ SATELLITE STREAMING'}
                </Text>
                <Text style={styles.statusBannerUser}>
                  Broadcasting: <Text style={styles.statusBannerUserBold}>{session.userName}</Text>
                </Text>
              </View>
            </View>
            <View style={styles.pingBadge}>
              <Text style={styles.pingText}>
                {secondsAgo === 0 ? 'live' : `${secondsAgo}s`}
              </Text>
            </View>
          </View>

          {/* Map Container */}
          <View style={[styles.mapContainer, { borderColor: isSOS ? Palette.borderCoral : Palette.borderGlass }]}>
            {Platform.OS !== 'web' && MapViewComponent ? (
              <MapViewComponent
                style={styles.mapView}
                customMapStyle={DarkMapStyle}
                initialRegion={{
                  latitude: session.latitude,
                  longitude: session.longitude,
                  latitudeDelta: 0.01,
                  longitudeDelta: 0.01,
                }}
                region={{
                  latitude: session.latitude,
                  longitude: session.longitude,
                  latitudeDelta: 0.008,
                  longitudeDelta: 0.008,
                }}
              >
                {PolylineComponent &&
                  session.journey?.plannedRoute &&
                  session.journey.plannedRoute.length >= 2 && (
                    <PolylineComponent
                      coordinates={session.journey.plannedRoute}
                      strokeColor={Palette.accentTeal}
                      strokeWidth={4}
                      lineDashPattern={[8, 4]}
                    />
                  )}
                {PolylineComponent &&
                  session.trail &&
                  session.trail.length >= 2 && (
                    <PolylineComponent
                      coordinates={session.trail}
                      strokeColor={
                        isSOS || session.deviation?.status === 'escalated'
                          ? Palette.accentCoral
                          : Palette.accentPeachDark
                      }
                      strokeWidth={4}
                    />
                  )}
                {MarkerComponent && session.journey?.pickupCoords && (
                  <MarkerComponent
                    coordinate={session.journey.pickupCoords}
                    title="Pickup"
                    description={session.journey.pickup}
                    pinColor="green"
                  />
                )}
                {MarkerComponent && session.journey?.destinationCoords && (
                  <MarkerComponent
                    coordinate={session.journey.destinationCoords}
                    title="Destination"
                    description={session.journey.destination}
                    pinColor="red"
                  />
                )}
                {CircleComponent && (
                  <CircleComponent
                    center={{ latitude: session.latitude, longitude: session.longitude }}
                    radius={Math.max(20, session.accuracy || 25)}
                    fillColor={isSOS ? 'rgba(225, 29, 72, 0.16)' : 'rgba(13, 148, 136, 0.14)'}
                    strokeColor={isSOS ? Palette.accentCoral : Palette.accentTeal}
                    strokeWidth={1.5}
                  />
                )}
                {MarkerComponent && (
                  <MarkerComponent
                    coordinate={{ latitude: session.latitude, longitude: session.longitude }}
                    title={session.userName}
                    description={`Accuracy: ±${Math.round(session.accuracy || 10)}m`}
                  >
                    <View style={styles.customPin}>
                      <View style={[
                        styles.pinOuterPulse,
                        { backgroundColor: isSOS ? 'rgba(225,29,72,0.35)' : 'rgba(13,148,136,0.35)' }
                      ]} />
                      <View style={[
                        styles.pinInnerCore,
                        { backgroundColor: isSOS ? Palette.accentCoral : Palette.accentTeal }
                      ]} />
                    </View>
                  </MarkerComponent>
                )}
              </MapViewComponent>
            ) : (
              /* Web / Fallback */
              <View style={styles.radarFallback}>
                <Ionicons
                  name={isSOS ? 'warning' : 'navigate'}
                  size={40}
                  color={isSOS ? Palette.accentCoral : Palette.accentTeal}
                />
                <Text style={styles.radarCoords}>
                  {session.latitude.toFixed(5)}, {session.longitude.toFixed(5)}
                </Text>
                <Text style={styles.radarAccuracy}>Accuracy ±{Math.round(session.accuracy || 10)}m</Text>
              </View>
            )}

            {/* Floating Coord Pill */}
            <View style={styles.floatingCoordPill}>
              <Ionicons name="location" size={12} color={Palette.accentLime} />
              <Text style={styles.floatingCoordText}>
                {session.latitude.toFixed(5)}, {session.longitude.toFixed(5)}
              </Text>
            </View>

            {/* Map corner label */}
            <View style={styles.mapCornerLabel}>
              <Text style={styles.mapCornerText}>LIVE</Text>
            </View>
          </View>

          {/* Telemetry Detail Row */}
          <View style={styles.telemetryRow}>
            <View style={styles.telemetryChip}>
              <Ionicons name="locate-outline" size={12} color={Palette.accentTeal} />
              <Text style={styles.telemetryChipLabel}>LAT</Text>
              <Text style={styles.telemetryChipValue}>{session.latitude.toFixed(5)}</Text>
            </View>
            <View style={styles.telemetryChip}>
              <Ionicons name="locate-outline" size={12} color={Palette.accentTeal} />
              <Text style={styles.telemetryChipLabel}>LNG</Text>
              <Text style={styles.telemetryChipValue}>{session.longitude.toFixed(5)}</Text>
            </View>
            <View style={styles.telemetryChip}>
              <Ionicons name="radio-button-on-outline" size={12} color={Palette.accentLime} />
              <Text style={styles.telemetryChipLabel}>ACC</Text>
              <Text style={styles.telemetryChipValue}>±{Math.round(session.accuracy || 10)}m</Text>
            </View>
            <View style={styles.telemetryChip}>
              <Ionicons name="time-outline" size={12} color={Palette.accentTeal} />
              <Text style={styles.telemetryChipLabel}>UPDATED</Text>
              <Text style={styles.telemetryChipValue}>
                {new Date(session.updatedAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </Text>
            </View>
          </View>

          {session.deviation && (
            <View
              style={[
                styles.deviationBanner,
                session.deviation.status === 'escalated' ||
                session.deviation.status === 'awaiting_confirmation'
                  ? styles.escalatedBanner
                  : styles.deviationInfoBanner,
              ]}
            >
              <Ionicons
                name={
                  session.deviation.status === 'escalated' ||
                  session.deviation.status === 'awaiting_confirmation'
                    ? 'alert-circle'
                    : 'shield-checkmark'
                }
                size={16}
                color={
                  session.deviation.status === 'escalated' ||
                  session.deviation.status === 'awaiting_confirmation'
                    ? Palette.accentCoral
                    : Palette.accentTeal
                }
              />
              <Text
                style={
                  session.deviation.status === 'escalated' ||
                  session.deviation.status === 'awaiting_confirmation'
                    ? styles.escalatedText
                    : styles.deviationInfoText
                }
              >
                {session.deviation.status === 'escalated'
                  ? `ROUTE DEVIATION ESCALATED: ${Math.round(session.deviation.distanceMeters)}m off planned route.`
                  : session.deviation.status === 'awaiting_confirmation'
                    ? `DEVIATION CHECK PENDING: Waiting for rider safety confirmation (${Math.round(session.deviation.distanceMeters)}m off route).`
                    : session.deviation.status === 'acknowledged_safe'
                      ? `DETOUR CONFIRMED SAFE by rider (${Math.round(session.deviation.distanceMeters)}m off planned route).`
                      : session.deviation.status === 'drifting'
                        ? `MONITORING GPS DRIFT (${Math.round(session.deviation.distanceMeters)}m from planned route).`
                        : `ON PLANNED ROUTE (${Math.round(session.deviation.distanceMeters)}m offset).`}
              </Text>
            </View>
          )}

          {session.escalatedAt ? (
            <View style={styles.escalatedBanner}>
              <Ionicons name="warning" size={16} color={Palette.accentCoral} />
              <Text style={styles.escalatedText}>
                OVERDUE ESCALATION: Safe Arrival Watch was not confirmed by ETA ({new Date(session.escalatedAt).toLocaleTimeString()}).
              </Text>
            </View>
          ) : null}

          {session.journey ? (
            <View style={styles.journeyCard}>
              <View style={styles.journeyCardHeader}>
                <Text style={styles.journeyCardKicker}>
                  JOURNEY &amp; CAB DETAILS • {session.journey.journeyName}
                </Text>
                {session.journey.arrivedSafely ? (
                  <View style={styles.arrivedPill}>
                    <Ionicons name="checkmark-circle" size={12} color={Palette.accentLime} />
                    <Text style={styles.arrivedPillText}>ARRIVED SAFELY</Text>
                  </View>
                ) : null}
              </View>

              <View style={styles.journeyRow}>
                <Text style={styles.journeyLabel}>Route</Text>
                <Text style={styles.journeyValue}>
                  {session.journey.pickup} → {session.journey.destination}
                </Text>
              </View>
              {(session.journey.vehicleModel || session.journey.vehiclePlate) ? (
                <View style={styles.journeyRow}>
                  <Text style={styles.journeyLabel}>Vehicle</Text>
                  <Text style={styles.journeyValue}>
                    {[session.journey.vehicleModel, session.journey.vehiclePlate].filter(Boolean).join(' • ')}
                  </Text>
                </View>
              ) : null}
              {session.journey.driverName ? (
                <View style={styles.journeyRow}>
                  <Text style={styles.journeyLabel}>Driver</Text>
                  <Text style={styles.journeyValue}>
                    {session.journey.driverName}
                    {session.journey.driverPhone ? ` (${session.journey.driverPhone})` : ''}
                  </Text>
                </View>
              ) : null}
              {session.journey.rideReference ? (
                <View style={styles.journeyRow}>
                  <Text style={styles.journeyLabel}>Booking Ref</Text>
                  <Text style={styles.journeyValue}>{session.journey.rideReference}</Text>
                </View>
              ) : null}
              {session.journey.routeDistanceMeters ? (
                <View style={styles.journeyRow}>
                  <Text style={styles.journeyLabel}>Planned Route</Text>
                  <Text style={styles.journeyValue}>
                    {formatDistanceMeters(session.journey.routeDistanceMeters)} • ~
                    {formatDurationSeconds(session.journey.routeDurationSeconds || 0)}
                  </Text>
                </View>
              ) : null}
              {session.journey.etaTimestamp ? (
                <View style={styles.journeyRow}>
                  <Text style={styles.journeyLabel}>Expected ETA</Text>
                  <Text style={styles.journeyValue}>
                    {new Date(session.journey.etaTimestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </Text>
                </View>
              ) : null}
              {session.journey.notes ? (
                <View style={styles.journeyRow}>
                  <Text style={styles.journeyLabel}>Notes</Text>
                  <Text style={styles.journeyValue}>{session.journey.notes}</Text>
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Action Buttons */}
          <View style={styles.actionRow}>
            <TouchableOpacity style={styles.actionBtnPrimary} onPress={openDirections} activeOpacity={0.82}>
              <Ionicons name="navigate-outline" size={18} color="#FFFFFF" />
              <Text style={styles.actionBtnPrimaryText}>Get Directions</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.actionBtnDanger} onPress={callEmergency} activeOpacity={0.82}>
              <Ionicons name="call" size={18} color="#FFFFFF" />
              <Text style={styles.actionBtnDangerText}>Call 112</Text>
            </TouchableOpacity>
          </View>
        </View>

      ) : (
        /* Empty / Prompt State */
        <View style={styles.promptSection}>
          <View style={styles.promptOrbWrap}>
            <View style={styles.promptOrbOuter}>
              <View style={styles.promptOrbInner}>
                <Ionicons name="globe-outline" size={34} color={Palette.accentTeal} />
              </View>
            </View>
          </View>
          <Text style={styles.promptTitle}>Enter a Tracking ID</Text>
          <Text style={styles.promptDesc}>
            Paste a valid SafeNest session identifier above to monitor real-time coordinates dispatched by your emergency contact.
          </Text>
          <View style={styles.promptHintRow}>
            <View style={styles.promptHint}>
              <Ionicons name="flash-outline" size={13} color={Palette.accentLime} />
              <Text style={styles.promptHintText}>Live GPS</Text>
            </View>
            <View style={styles.promptHint}>
              <Ionicons name="shield-checkmark-outline" size={13} color={Palette.accentTeal} />
              <Text style={styles.promptHintText}>Encrypted</Text>
            </View>
            <View style={styles.promptHint}>
              <Ionicons name="phone-portrait-outline" size={13} color={Palette.accentLime} />
              <Text style={styles.promptHintText}>No App Needed</Text>
            </View>
          </View>
        </View>
      )}

      {/* ── Footer ── */}
      <View style={styles.footer}>
        <View style={styles.footerDivider} />
        <View style={styles.footerContent}>
          <View style={styles.footerBrand}>
            <View style={styles.footerBrandDot} />
            <Text style={styles.footerBrandText}>SAFENEST</Text>
          </View>
          <Text style={styles.footerTagline}>Safety. Everywhere. Always.</Text>
        </View>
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
    paddingTop: Platform.select({ ios: 58, android: 44 }) ?? 44,
    paddingBottom: 100,
  },

  /* ── Header Bar ── */
  headerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.four,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  brandLogoImg: {
    width: 20,
    height: 20,
  },
  brandDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: Palette.accentTeal,
  },
  brandText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 2,
  },

  /* ── Hero Section ── */
  heroSection: {
    marginBottom: Spacing.four,
  },
  heroIconWrap: {
    width: 52,
    height: 52,
    borderRadius: Radius.lg,
    backgroundColor: Palette.accentTealSoft,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.three,
  },
  heroKicker: {
    color: Palette.accentTeal,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 2,
    marginBottom: 10,
  },
  heroTitle: {
    color: Palette.textPrimary,
    fontSize: 38,
    fontWeight: '900',
    letterSpacing: -1,
    lineHeight: 42,
    marginBottom: 12,
  },
  heroSubtitle: {
    color: Palette.textSecondary,
    fontSize: 14,
    lineHeight: 21,
    maxWidth: 300,
  },

  /* Divider */
  divider: {
    height: 1,
    backgroundColor: Palette.borderSubtle,
    marginBottom: Spacing.four,
  },

  /* ── Input Section ── */
  inputSection: {
    marginBottom: Spacing.four,
    gap: 10,
  },
  inputSectionLabel: {
    color: Palette.accentTeal,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.8,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    paddingHorizontal: 14,
    paddingVertical: 2,
    gap: 8,
  },
  inputRowFocused: {
    borderColor: Palette.accentTeal,
    backgroundColor: 'rgba(13, 148, 136, 0.06)',
  },
  inputIcon: {
    flexShrink: 0,
  },
  textInput: {
    flex: 1,
    color: Palette.textPrimary,
    fontSize: 15,
    paddingVertical: 12,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  clearBtn: {
    padding: 4,
  },
  connectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Palette.accentTeal,
    borderRadius: Radius.md,
    paddingVertical: 14,
    paddingHorizontal: 24,
  },
  connectBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.3,
  },

  /* ── Loading State ── */
  loadingCard: {
    alignItems: 'center',
    padding: Spacing.five,
    gap: 10,
  },
  loadingOrb: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: Palette.accentTealSoft,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  loadingTitle: {
    color: Palette.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  loadingDesc: {
    color: Palette.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  loadingPulseRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 4,
  },
  loadingPulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Palette.accentTeal,
  },

  /* ── Revoked State ── */
  revokedContainer: {
    alignItems: 'center',
    paddingVertical: Spacing.five,
    gap: 12,
  },
  revokedIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: Palette.accentCoralSoft,
    borderWidth: 1,
    borderColor: Palette.borderCoral,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  revokedHeadline: {
    color: Palette.accentCoral,
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: -0.5,
  },
  revokedUser: {
    color: Palette.textSecondary,
    fontSize: 14,
  },
  revokedInfoBox: {
    width: '100%',
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderCoral,
    padding: Spacing.three,
    gap: 10,
    marginVertical: 4,
  },
  revokedInfoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  revokedInfoText: {
    color: Palette.textMuted,
    fontSize: 13,
    lineHeight: 18,
  },
  returnBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    width: '100%',
    paddingVertical: 14,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    marginTop: 4,
  },
  returnBtnText: {
    color: Palette.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },

  /* ── Active Session ── */
  activeSection: {
    gap: 14,
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.md,
    borderWidth: 1,
    padding: 14,
  },
  statusBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  statusLiveDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    flexShrink: 0,
  },
  statusBannerTitle: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 2,
  },
  statusBannerUser: {
    color: Palette.textMuted,
    fontSize: 12,
  },
  statusBannerUserBold: {
    color: Palette.textSecondary,
    fontWeight: '700',
  },
  pingBadge: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    backgroundColor: 'rgba(13, 148, 136, 0.10)',
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.25)',
  },
  pingText: {
    color: Palette.accentTeal,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },

  /* Map */
  mapContainer: {
    width: '100%',
    height: 310,
    borderRadius: Radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    backgroundColor: Palette.bgSecondary,
    position: 'relative',
  },
  borderGlass: {
    borderColor: Palette.borderGlass,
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
    width: 28,
    height: 28,
    borderRadius: 14,
    position: 'absolute',
  },
  pinInnerCore: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  radarFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  radarCoords: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '800',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  radarAccuracy: {
    color: Palette.textMuted,
    fontSize: 12,
  },
  floatingCoordPill: {
    position: 'absolute',
    bottom: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(251, 249, 245, 0.94)',
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  floatingCoordText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  mapCornerLabel: {
    position: 'absolute',
    top: 12,
    right: 12,
    backgroundColor: 'rgba(13, 148, 136, 0.14)',
    borderRadius: Radius.sm,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.30)',
  },
  mapCornerText: {
    color: Palette.accentTeal,
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 1.5,
  },

  /* Telemetry Row */
  telemetryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  telemetryChip: {
    flex: 1,
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: 10,
    alignItems: 'center',
    gap: 4,
  },
  telemetryChipLabel: {
    color: Palette.textMuted,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  telemetryChipValue: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '700',
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  escalatedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Palette.accentCoralSoft,
    borderWidth: 1,
    borderColor: Palette.borderCoral,
    borderRadius: Radius.md,
    padding: 12,
  },
  deviationBanner: {
    borderRadius: Radius.md,
  },
  deviationInfoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(13, 148, 136, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.25)',
    borderRadius: Radius.md,
    padding: 12,
  },
  deviationInfoText: {
    flex: 1,
    color: Palette.accentTeal,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 17,
  },
  escalatedText: {
    flex: 1,
    color: Palette.accentCoral,
    fontSize: 12,
    fontWeight: '700',
    lineHeight: 17,
  },
  journeyCard: {
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    padding: 14,
    gap: 8,
  },
  journeyCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 2,
  },
  journeyCardKicker: {
    color: Palette.accentTeal,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  arrivedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Palette.accentLimeSoft,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: Radius.full,
  },
  arrivedPillText: {
    color: Palette.accentLime,
    fontSize: 10,
    fontWeight: '800',
  },
  journeyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 3,
    borderBottomWidth: 1,
    borderBottomColor: Palette.borderSubtle,
  },
  journeyLabel: {
    color: Palette.textMuted,
    fontSize: 12,
    fontWeight: '600',
    minWidth: 84,
  },
  journeyValue: {
    flex: 1,
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'right',
  },

  /* Action Buttons */
  actionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  actionBtnPrimary: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Palette.accentTeal,
    borderRadius: Radius.md,
    paddingVertical: 14,
  },
  actionBtnPrimaryText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  actionBtnDanger: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Palette.accentCoral,
    borderRadius: Radius.md,
    paddingVertical: 14,
  },
  actionBtnDangerText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },

  /* ── Prompt / Empty State ── */
  promptSection: {
    alignItems: 'center',
    paddingVertical: Spacing.five,
    gap: 12,
  },
  promptOrbWrap: {
    marginBottom: 4,
  },
  promptOrbOuter: {
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: 'rgba(13, 148, 136, 0.06)',
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptOrbInner: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: Palette.accentTealSoft,
    borderWidth: 1,
    borderColor: 'rgba(13, 148, 136, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptTitle: {
    color: Palette.textPrimary,
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: -0.4,
  },
  promptDesc: {
    color: Palette.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
  promptHintRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  promptHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.full,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  promptHintText: {
    color: Palette.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },

  /* ── Footer ── */
  footer: {
    marginTop: Spacing.five,
  },
  footerDivider: {
    height: 1,
    backgroundColor: Palette.borderSubtle,
    marginBottom: 16,
  },
  footerContent: {
    alignItems: 'center',
    gap: 4,
  },
  footerBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  footerBrandDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: Palette.accentTeal,
  },
  footerBrandText: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 2,
  },
  footerTagline: {
    color: Palette.textMuted,
    fontSize: 11,
    letterSpacing: 0.5,
  },
});
