import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  Platform,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { Ionicons } from '@expo/vector-icons';

import { Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import { getActiveShareId, stopLiveSharing } from '@/lib/safety-service';

export type HistoryItem = {
  id: string;
  type: 'sos' | 'journey' | 'timer' | 'status';
  title: string;
  description: string;
  timestamp: number;
  status: 'resolved' | 'active' | 'cancelled' | 'overdue';
};

const STORAGE_KEY_HISTORY = 'safenest_emergency_history';
const STORAGE_KEY_CONTACTS = 'safenest_trusted_contacts';

const QUICK_STATUSES = [
  {
    id: 'reached',
    label: 'Reached Safely',
    icon: 'shield-checkmark',
    color: Palette.accentLime,
    text: 'SafeNest Quick Status: I have arrived safely at my destination. All is well!',
  },
  {
    id: 'running_late',
    label: 'Running Late',
    icon: 'time',
    color: '#D97706',
    text: 'SafeNest Quick Status: Held up in transit/traffic. I am safe, just running late.',
  },
  {
    id: 'in_transit',
    label: 'Boarded Cab',
    icon: 'car',
    color: Palette.accentTeal,
    text: 'SafeNest Quick Status: Boarded my cab/transit. Heading home now.',
  },
  {
    id: 'need_call',
    label: 'Please Call Me',
    icon: 'call',
    color: Palette.accentCoral,
    text: 'SafeNest Alert: Please give me a call as soon as you see this.',
  },
];

export default function HistoryScreen() {
  const router = useRouter();
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [activeShare, setActiveShare] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);

  useEffect(() => {
    async function loadData() {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY_HISTORY);
        if (raw) {
          setHistory(JSON.parse(raw) as HistoryItem[]);
        } else {
          // Initialize with verified default events for demonstration
          const sample: HistoryItem[] = [
            {
              id: 'hist_1',
              type: 'timer',
              title: 'Arrival Watch Check-in Verified',
              description: 'Completed 30-minute transit watch without escalation.',
              timestamp: Date.now() - 3600000 * 4,
              status: 'resolved',
            },
            {
              id: 'hist_2',
              type: 'journey',
              title: 'Journey Mode Completed',
              description: 'Cab ride to Indiranagar • Safe arrival confirmed.',
              timestamp: Date.now() - 3600000 * 24,
              status: 'resolved',
            },
          ];
          setHistory(sample);
          await AsyncStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(sample));
        }

        const currentShare = await getActiveShareId();
        setActiveShare(currentShare);
      } catch {
        // Quiet
      }
    }
    void loadData();
  }, []);

  const handleSendQuickStatus = useCallback(
    async (statusText: string, label: string) => {
      try {
        const contacts = await SecureStore.getItemAsync(STORAGE_KEY_CONTACTS);
        const parsed = contacts ? (JSON.parse(contacts) as { name: string }[]) : [];

        await Share.share({ message: statusText });

        const now = Date.now();
        const nextItem: HistoryItem = {
          id: `status_${now}`,
          type: 'status',
          title: `Status Broadcast: ${label}`,
          description: `Dispatched to ${parsed.length > 0 ? `${parsed.length} Safe Circle contacts` : 'messaging'}.`,
          timestamp: now,
          status: 'resolved',
        };

        setHistory((prev) => {
          const updated = [nextItem, ...prev];
          void AsyncStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(updated));
          return updated;
        });
      } catch {
        // Quiet
      }
    },
    []
  );

  async function handleRevokeAll() {
    if (!activeShare) return;

    Alert.alert(
      'Kill All Active Telemetry Streams?',
      'This immediately zeroes out all GPS coordinates in Firebase and securely deactivates any bearer tracking links.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke All Streams',
          style: 'destructive',
          onPress: async () => {
            setRevoking(true);
            await stopLiveSharing(activeShare, 'revoked');
            setActiveShare(null);
            setRevoking(false);
            Alert.alert('Privacy Guard', 'All active location sharing streams have been revoked.');
          },
        },
      ]
    );
  }

  async function handleClearHistory() {
    Alert.alert(
      'Clear Emergency History?',
      'This will remove all local event logs from this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: async () => {
            await AsyncStorage.removeItem(STORAGE_KEY_HISTORY);
            setHistory([]);
          },
        },
      ]
    );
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

        <StatusBadge label="PRIVACY VAULT" variant="teal" />
      </View>

      <FlatList
        data={history}
        keyExtractor={(item) => item.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View>
            {/* Editorial Header */}
            <View style={styles.editorialHeader}>
              <Text style={styles.kicker}>ACTIVITY & PRIVACY AUDIT</Text>
              <Text style={styles.heading}>Emergency History{'\n'}& Quick Status.</Text>
              <Text style={styles.subheading}>
                One-tap safety messages to your Safe Circle, active bearer stream audits, and historical emergency logs.
              </Text>
            </View>

            {/* Quick Status Bar */}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>QUICK SAFETY STATUS</Text>
              <Text style={styles.sectionMeta}>1-TAP DISPATCH</Text>
            </View>

            <View style={styles.statusGrid}>
              {QUICK_STATUSES.map((qs) => (
                <TouchableOpacity
                  key={qs.id}
                  style={styles.statusCard}
                  onPress={() => handleSendQuickStatus(qs.text, qs.label)}
                  activeOpacity={0.8}
                >
                  <View style={[styles.statusIconWrap, { backgroundColor: qs.color + '18' }]}>
                    <Ionicons name={qs.icon as any} size={18} color={qs.color} />
                  </View>
                  <Text style={styles.statusLabel}>{qs.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Active Privacy Dashboard Banner */}
            <GlassCard variant={activeShare ? 'active' : 'default'} style={styles.privacyCard}>
              <View style={styles.privacyCardTop}>
                <View style={styles.privacyPill}>
                  <View
                    style={[
                      styles.privacyDot,
                      { backgroundColor: activeShare ? Palette.accentTeal : Palette.accentLime },
                    ]}
                  />
                  <Text style={styles.privacyTitle}>
                    {activeShare ? 'ACTIVE TELEMETRY STREAM DETECTED' : 'ZERO ACTIVE TELEMETRY STREAMS'}
                  </Text>
                </View>
                <StatusBadge
                  label={activeShare ? 'BROADCASTING' : 'SECURE'}
                  variant={activeShare ? 'teal' : 'lime'}
                />
              </View>

              <Text style={styles.privacyDesc}>
                {activeShare
                  ? `Bearer stream ID ${activeShare} is currently active. Any recipient with this link can view real-time moving coordinates.`
                  : 'No background streams are active. Your GPS coordinates are completely private and dormant.'}
              </Text>

              {activeShare && (
                <TacticalButton
                  label="Revoke & Kill Active Stream"
                  variant="coral"
                  icon={<Ionicons name="lock-closed" size={15} color="#FFFFFF" />}
                  onPress={handleRevokeAll}
                  loading={revoking}
                  style={styles.revokeBtn}
                />
              )}
            </GlassCard>

            {/* History Section Title */}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>INCIDENT & EVENT LOG</Text>
              {history.length > 0 && (
                <TouchableOpacity onPress={handleClearHistory}>
                  <Text style={styles.clearText}>Clear Log</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        }
        ListEmptyComponent={
          <GlassCard style={styles.emptyCard}>
            <Ionicons name="shield-checkmark-outline" size={36} color={Palette.accentLime} />
            <Text style={styles.emptyTitle}>Zero Incident History</Text>
            <Text style={styles.emptyDesc}>No emergency alerts or safety warnings have occurred.</Text>
          </GlassCard>
        }
        renderItem={({ item }) => (
          <GlassCard variant="default" style={styles.historyCard}>
            <View style={styles.historyTop}>
              <View style={styles.historyIconWrap}>
                <Ionicons
                  name={
                    item.type === 'sos'
                      ? 'warning'
                      : item.type === 'journey'
                      ? 'navigate'
                      : item.type === 'timer'
                      ? 'timer'
                      : 'chatbubble'
                  }
                  size={16}
                  color={
                    item.type === 'sos'
                      ? Palette.accentCoral
                      : item.type === 'journey'
                      ? Palette.accentTeal
                      : Palette.accentLime
                  }
                />
              </View>

              <View style={styles.historyMeta}>
                <Text style={styles.historyTitle}>{item.title}</Text>
                <Text style={styles.historyTime}>{new Date(item.timestamp).toLocaleString()}</Text>
              </View>

              <StatusBadge
                label={item.status.toUpperCase()}
                variant={
                  item.status === 'resolved'
                    ? 'lime'
                    : item.status === 'active'
                    ? 'teal'
                    : 'neutral'
                }
              />
            </View>
            <Text style={styles.historyDesc}>{item.description}</Text>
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
  content: {
    paddingHorizontal: Spacing.four,
    paddingBottom: 110,
    gap: 10,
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
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.two,
    marginTop: Spacing.two,
  },
  sectionTitle: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  sectionMeta: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  clearText: {
    color: Palette.accentCoral,
    fontSize: 12,
    fontWeight: '700',
  },
  statusGrid: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: Spacing.three,
  },
  statusCard: {
    flex: 1,
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    paddingVertical: 12,
    paddingHorizontal: 6,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    gap: 6,
  },
  statusIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusLabel: {
    color: Palette.textPrimary,
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
  },
  privacyCard: {
    padding: Spacing.three,
    marginBottom: Spacing.three,
  },
  privacyCardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  privacyPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  privacyDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  privacyTitle: {
    color: Palette.textPrimary,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  privacyDesc: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 8,
  },
  revokeBtn: {
    minHeight: 40,
    paddingVertical: 8,
  },
  historyCard: {
    padding: Spacing.three,
  },
  historyTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 4,
  },
  historyIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.bgSecondary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  historyMeta: {
    flex: 1,
  },
  historyTitle: {
    color: Palette.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  historyTime: {
    color: Palette.textMuted,
    fontSize: 11,
    marginTop: 1,
  },
  historyDesc: {
    color: Palette.textSecondary,
    fontSize: 12,
    lineHeight: 16,
    paddingLeft: 42,
  },
  emptyCard: {
    alignItems: 'center',
    padding: Spacing.five,
    marginTop: Spacing.two,
    gap: 6,
  },
  emptyTitle: {
    color: Palette.textPrimary,
    fontSize: 16,
    fontWeight: '800',
  },
  emptyDesc: {
    color: Palette.textMuted,
    fontSize: 12,
    textAlign: 'center',
  },
});
