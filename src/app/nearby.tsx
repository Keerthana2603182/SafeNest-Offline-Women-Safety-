import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Platform,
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
  acquireRealCurrentPosition,
  openAppLocationSettings,
} from '@/lib/location-tracking';
import {
  buildPlaceDirectionsUrl,
  NearbyPlaceResult,
  NearbyServiceKind,
  searchNearbyEmergencyPlaces,
} from '@/lib/nearby-places';
import { formatDistanceMeters } from '@/lib/route-deviation';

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

const NATIONAL_HELPLINES = [
  { id: 'nat_112', name: 'National Emergency', number: '112', category: 'All Emergencies' },
  { id: 'nat_100', name: 'Police Control', number: '100', category: 'Police' },
  { id: 'nat_108', name: 'Ambulance', number: '108', category: 'Medical' },
  { id: 'nat_1091', name: 'Women Helpline', number: '1091', category: 'Safety Desk' },
];

export default function NearbyServicesScreen() {
  const router = useRouter();
  const [activeKind, setActiveKind] = useState<NearbyServiceKind | null>(null);
  const [currentCoords, setCurrentCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [loadingLocation, setLoadingLocation] = useState(true);
  const [locationDenied, setLocationDenied] = useState(false);
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [nearbyPlaces, setNearbyPlaces] = useState<NearbyPlaceResult[]>([]);
  const searchAbortRef = useRef<AbortController | null>(null);

  async function refreshRealLocation(silent = true): Promise<{ latitude: number; longitude: number } | null> {
    setLoadingLocation(true);
    const coords = await acquireRealCurrentPosition('Nearby Emergency Services', { silent });
    if (coords) {
      const point = { latitude: coords.latitude, longitude: coords.longitude };
      setCurrentCoords(point);
      setLocationDenied(false);
      setLoadingLocation(false);
      return point;
    }
    setCurrentCoords(null);
    setLocationDenied(true);
    setLoadingLocation(false);
    return null;
  }

  useEffect(() => {
    let active = true;
    async function initLocation() {
      const coords = await acquireRealCurrentPosition('Nearby Emergency Services', { silent: true });
      if (!active) return;
      if (coords) {
        setCurrentCoords({ latitude: coords.latitude, longitude: coords.longitude });
        setLocationDenied(false);
      } else {
        setCurrentCoords(null);
        setLocationDenied(true);
      }
      setLoadingLocation(false);
    }
    void initLocation();
    return () => {
      active = false;
      searchAbortRef.current?.abort();
    };
  }, []);

  async function callNumber(phone: string) {
    const url = `tel:${phone}`;
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Calling Unavailable', `Direct dialing to ${phone} is unavailable on this device.`);
    }
  }

  async function openDirections(place: NearbyPlaceResult) {
    const googleNavUrl =
      Platform.OS === 'android'
        ? `google.navigation:q=${place.latitude},${place.longitude}`
        : null;
    const webUrl = buildPlaceDirectionsUrl(place);
    try {
      if (googleNavUrl && (await Linking.canOpenURL(googleNavUrl))) {
        await Linking.openURL(googleNavUrl);
        return;
      }
      await Linking.openURL(webUrl);
    } catch {
      Alert.alert('Directions Unavailable', 'Could not open Maps directions on this device.');
    }
  }

  // Opens real-time external Maps search when user taps external fallback
  async function searchMapsForQuery(query: string) {
    const webUrl = currentCoords
      ? `https://www.google.com/maps/search/${encodeURIComponent(query)}/@${currentCoords.latitude},${currentCoords.longitude},14z`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

    const geoUrl = currentCoords
      ? `geo:${currentCoords.latitude},${currentCoords.longitude}?q=${encodeURIComponent(query)}`
      : null;

    try {
      if (geoUrl && (await Linking.canOpenURL(geoUrl))) {
        await Linking.openURL(geoUrl);
        return;
      }
      await Linking.openURL(webUrl);
    } catch {
      Alert.alert('Maps Unavailable', 'Could not open Google Maps for local emergency search.');
    }
  }

  async function handleSearchNearby(kind: NearbyServiceKind) {
    searchAbortRef.current?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    searchAbortRef.current = controller;

    setActiveKind(kind);
    setSearchError(null);
    setSearchingPlaces(true);

    try {
      const coords = currentCoords ?? (await refreshRealLocation(false));
      if (!coords) {
        setSearchError('Location permission or GPS is required to search nearby services.');
        setNearbyPlaces([]);
        return;
      }

      const results = await searchNearbyEmergencyPlaces(coords, kind, {
        radiusMeters: 6000,
        signal: controller?.signal,
      });
      if (controller?.signal.aborted) return;
      setNearbyPlaces(results);
      if (results.length === 0) {
        setSearchError(
          `No ${kind === 'police' ? 'police stations' : 'hospitals'} returned within 6 km in map data.`
        );
      }
    } catch (err) {
      if (controller?.signal.aborted) return;
      setNearbyPlaces([]);
      setSearchError(
        err instanceof Error
          ? err.message
          : 'Could not load nearby locations. Check your internet connection.'
      );
    } finally {
      if (!controller?.signal.aborted) {
        setSearchingPlaces(false);
      }
    }
  }

  return (
    <View style={styles.root}>
      {/* Top Header */}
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
          accessibilityLabel="Back to dashboard"
        >
          <Ionicons name="chevron-back" size={16} color={Palette.textPrimary} />
          <Text style={styles.backBtnText}>Back</Text>
        </TouchableOpacity>

        <SafeNestBrandBadge variant="header" label="SafeNest" logoSize={24} />

        <StatusBadge
          label={currentCoords ? 'GPS Ready' : 'GPS Off'}
          variant={currentCoords ? 'lime' : 'warning'}
          pulse={Boolean(currentCoords)}
        />
      </View>

      {/* Clean Header */}
      <View style={styles.headerBox}>
        <Text style={styles.heading}>Nearby Emergency</Text>
        <Text style={styles.subheading}>
          Find verified local police stations and hospitals near your current location.
        </Text>
      </View>

      {/* Live Map */}
      <View style={styles.mapContainer}>
        {Platform.OS !== 'web' && MapViewComponent && currentCoords ? (
          <MapViewComponent
            style={styles.mapView}
            customMapStyle={DarkMapStyle}
            region={{
              latitude: currentCoords.latitude,
              longitude: currentCoords.longitude,
              latitudeDelta: 0.055,
              longitudeDelta: 0.055,
            }}
          >
            {CircleComponent && (
              <CircleComponent
                center={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                radius={250}
                fillColor="rgba(5, 150, 105, 0.15)"
                strokeColor="rgba(5, 150, 105, 0.5)"
                strokeWidth={2}
              />
            )}
            {MarkerComponent && (
              <MarkerComponent
                coordinate={{ latitude: currentCoords.latitude, longitude: currentCoords.longitude }}
                title="Your Location"
                description="Current GPS Position"
              >
                <View style={styles.userPin}>
                  <View style={styles.userPinPulse} />
                  <View style={styles.userPinCore} />
                </View>
              </MarkerComponent>
            )}
            {MarkerComponent &&
              nearbyPlaces.map((place) => (
                <MarkerComponent
                  key={place.id}
                  coordinate={{ latitude: place.latitude, longitude: place.longitude }}
                  title={place.name}
                  description={`${formatDistanceMeters(place.distanceMeters)}${place.phone ? ` · ${place.phone}` : ''}`}
                >
                  <View
                    style={[
                      styles.servicePin,
                      place.kind === 'police' ? styles.servicePinPolice : styles.servicePinHospital,
                    ]}
                  >
                    <Ionicons
                      name={place.kind === 'police' ? 'shield' : 'medkit'}
                      size={11}
                      color="#FFFFFF"
                    />
                  </View>
                </MarkerComponent>
              ))}
          </MapViewComponent>
        ) : (
          <View style={styles.radarFallback}>
            <View style={styles.radarOrb}>
              <Ionicons
                name={locationDenied ? 'location-outline' : 'navigate'}
                size={24}
                color={locationDenied ? '#B45309' : Palette.accentTeal}
              />
            </View>
            <Text style={styles.radarText}>
              {loadingLocation
                ? 'Acquiring real GPS coordinates...'
                : locationDenied
                ? 'Location permission or GPS unavailable'
                : 'GPS Location Ready'}
            </Text>
            {currentCoords ? (
              <Text style={styles.radarCoords}>
                {currentCoords.latitude.toFixed(4)}, {currentCoords.longitude.toFixed(4)}
              </Text>
            ) : locationDenied && !loadingLocation ? (
              <View style={styles.permRecoveryRow}>
                <TouchableOpacity onPress={() => void refreshRealLocation(false)} style={styles.permRecoveryBtn}>
                  <Text style={styles.permRecoveryText}>Retry GPS</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => void openAppLocationSettings()} style={styles.permRecoveryBtn}>
                  <Text style={styles.permRecoveryText}>Open Settings</Text>
                </TouchableOpacity>
              </View>
            ) : null}
          </View>
        )}
      </View>

      {/* Two Separate Medium-Sized Local Search Buttons */}
      <View style={styles.searchButtonsRow}>
        <TouchableOpacity
          style={[
            styles.mediumSearchBtn,
            styles.mediumPoliceBtn,
            activeKind === 'police' && styles.mediumSearchBtnSelected,
          ]}
          onPress={() => void handleSearchNearby('police')}
          activeOpacity={0.85}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel="Search Local Police"
        >
          <Ionicons name="shield" size={18} color="#FFFFFF" />
          <Text style={styles.mediumSearchBtnText}>Search Local Police</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.mediumSearchBtn,
            styles.mediumHospitalBtn,
            activeKind === 'hospital' && styles.mediumSearchBtnSelected,
          ]}
          onPress={() => void handleSearchNearby('hospital')}
          activeOpacity={0.85}
          accessible={true}
          accessibilityRole="button"
          accessibilityLabel="Search Local Hospital"
        >
          <Ionicons name="medkit" size={18} color="#FFFFFF" />
          <Text style={styles.mediumSearchBtnText}>Search Local Hospital</Text>
        </TouchableOpacity>
      </View>

      {/* Results List */}
      <FlatList
        data={nearbyPlaces}
        keyExtractor={(item) => item.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.listContent}
        ListHeaderComponent={
          <View style={styles.resultsHeaderWrap}>
            {searchingPlaces && (
              <View style={styles.loadingResultsBox}>
                <ActivityIndicator size="small" color={Palette.accentTeal} />
                <Text style={styles.loadingResultsText}>
                  Searching nearby {activeKind === 'police' ? 'police stations' : 'hospitals'}...
                </Text>
              </View>
            )}

            {searchError && !searchingPlaces && (
              <GlassCard style={styles.errorBox}>
                <Text style={styles.errorBoxText}>{searchError}</Text>
                <View style={styles.errorActionsRow}>
                  {activeKind && (
                    <TouchableOpacity
                      onPress={() => void handleSearchNearby(activeKind)}
                      style={styles.retryActionPill}
                    >
                      <Text style={styles.retryActionText}>Retry</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() =>
                      void searchMapsForQuery(
                        activeKind === 'hospital' ? 'hospital emergency near me' : 'police station near me'
                      )
                    }
                    style={styles.retryActionPill}
                  >
                    <Text style={styles.retryActionText}>Search in Google Maps</Text>
                  </TouchableOpacity>
                </View>
              </GlassCard>
            )}

            {!activeKind && !searchingPlaces && (
              <Text style={styles.promptBanner}>
                Tap Search Local Police or Search Local Hospital above to list nearest verified locations.
              </Text>
            )}
          </View>
        }
        ListFooterComponent={
          <GlassCard variant="default" style={styles.helplinesFooterCard}>
            <Text style={styles.helplinesTitle}>VERIFIED NATIONAL HELPLINES</Text>
            <View style={styles.helplinesGrid}>
              {NATIONAL_HELPLINES.map((h) => (
                <TouchableOpacity
                  key={h.id}
                  style={styles.helplineChip}
                  onPress={() => void callNumber(h.number)}
                  activeOpacity={0.85}
                >
                  <Ionicons name="call" size={13} color={Palette.accentLime} />
                  <View>
                    <Text style={styles.helplineNum}>{h.number}</Text>
                    <Text style={styles.helplineLabel}>{h.name}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </View>
          </GlassCard>
        }
        renderItem={({ item }) => (
          <GlassCard variant="elevated" style={styles.serviceCard}>
            <View style={styles.cardTopRow}>
              <View style={styles.serviceIconOrb}>
                <Ionicons
                  name={item.kind === 'police' ? 'shield-checkmark' : 'medkit'}
                  size={18}
                  color={item.kind === 'police' ? Palette.accentCoral : Palette.accentTeal}
                />
              </View>

              <View style={styles.serviceMeta}>
                <Text style={styles.serviceName}>{item.name}</Text>
                <Text style={styles.serviceCategory}>
                  {formatDistanceMeters(item.distanceMeters)} away
                  {item.phone ? ` · ${item.phone}` : ''}
                </Text>
              </View>

              <StatusBadge
                label={item.kind === 'police' ? 'Police' : 'Hospital'}
                variant={item.kind === 'police' ? 'coral' : 'teal'}
              />
            </View>

            <Text style={styles.serviceAddress}>{item.address}</Text>

            {!item.phone && (
              <Text style={styles.noPhoneNote}>No direct phone number listed in map directory.</Text>
            )}

            <View style={styles.cardActionsRow}>
              <TacticalButton
                label="Directions"
                variant="secondary"
                icon={<Ionicons name="navigate-circle-outline" size={15} color={Palette.textPrimary} />}
                onPress={() => void openDirections(item)}
                style={styles.dirBtn}
              />

              {item.phone ? (
                <TacticalButton
                  label={`Call ${item.phone}`}
                  variant="primary"
                  icon={<Ionicons name="call" size={14} color="#FFFFFF" />}
                  onPress={() => void callNumber(item.phone!)}
                  style={styles.callBtn}
                />
              ) : null}
            </View>
          </GlassCard>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
  },
  topNav: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Platform.select({ ios: 60, android: 45 }) ?? 45,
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
  headerBox: {
    paddingHorizontal: Spacing.four,
    marginBottom: Spacing.three,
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
    fontSize: 28,
    fontWeight: '800',
    lineHeight: 34,
    letterSpacing: -0.6,
    marginBottom: 6,
  },
  subheading: {
    color: Palette.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  mapContainer: {
    height: 180,
    marginHorizontal: Spacing.four,
    borderRadius: Radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    backgroundColor: Palette.bgSecondary,
    marginBottom: Spacing.three,
    position: 'relative',
  },
  mapView: {
    width: '100%',
    height: '100%',
  },
  userPin: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  userPinPulse: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(5, 150, 105, 0.25)',
    position: 'absolute',
  },
  userPinCore: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: Palette.accentLime,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  servicePin: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: Palette.accentLime,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  servicePinPolice: {
    backgroundColor: Palette.accentCoral,
  },
  servicePinHospital: {
    backgroundColor: Palette.accentTeal,
  },
  radarFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarOrb: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: Palette.accentTealSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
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
    marginTop: 2,
  },
  permRecoveryRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 8,
  },
  permRecoveryBtn: {
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSurface,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  permRecoveryText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '700',
  },
  mapLaunchBar: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    right: 8,
    flexDirection: 'row',
    gap: 8,
  },
  mapLaunchBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 7,
    borderRadius: Radius.full,
    backgroundColor: Palette.accentCoral,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 3,
  },
  mapLaunchBtnHospital: {
    backgroundColor: Palette.accentTeal,
  },
  mapLaunchBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: Spacing.four,
    marginBottom: Spacing.three,
  },
  filterChip: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  filterChipActive: {
    backgroundColor: Palette.accentLimeSoft,
    borderColor: Palette.accentLime,
  },
  filterChipText: {
    fontSize: 10,
    fontWeight: '700',
    color: Palette.textSecondary,
    letterSpacing: 0.8,
  },
  filterChipTextActive: {
    color: Palette.accentLime,
  },
  listContent: {
    paddingHorizontal: Spacing.four,
    paddingBottom: 110,
    gap: 12,
  },
  serviceCard: {
    padding: Spacing.three,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 6,
  },
  serviceIconOrb: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Palette.bgSecondary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  serviceMeta: {
    flex: 1,
  },
  serviceName: {
    color: Palette.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  serviceCategory: {
    color: Palette.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  serviceAddress: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 6,
  },
  distanceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 10,
  },
  distanceText: {
    color: Palette.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  cardActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  callBtn: {
    flex: 1.3,
    minHeight: 42,
    paddingVertical: 8,
  },
  dirBtn: {
    flex: 1,
    minHeight: 42,
    paddingVertical: 8,
  },
  searchButtonsRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: Spacing.four,
    marginBottom: Spacing.three,
  },
  mediumSearchBtn: {
    flex: 1,
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: Radius.md,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  mediumPoliceBtn: {
    backgroundColor: Palette.accentCoral,
  },
  mediumHospitalBtn: {
    backgroundColor: Palette.accentTeal,
  },
  mediumSearchBtnSelected: {
    borderColor: Palette.textPrimary,
  },
  mediumSearchBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  resultsHeaderWrap: {
    gap: 8,
  },
  loadingResultsBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
  },
  loadingResultsText: {
    color: Palette.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
  errorBox: {
    padding: Spacing.three,
    gap: 8,
  },
  errorBoxText: {
    color: Palette.accentCoral,
    fontSize: 12,
    lineHeight: 17,
  },
  errorActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  retryActionPill: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
  },
  retryActionText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  promptBanner: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
    paddingVertical: 6,
  },
  noPhoneNote: {
    color: Palette.textMuted,
    fontSize: 11,
    marginBottom: 8,
  },
  helplinesFooterCard: {
    marginTop: Spacing.two,
    padding: Spacing.three,
    gap: 10,
  },
  helplinesTitle: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  helplinesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  helplineChip: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  helplineNum: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '800',
  },
  helplineLabel: {
    color: Palette.textSecondary,
    fontSize: 10,
    fontWeight: '600',
  },
});
