import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { Palette, Radius, Spacing } from '@/constants/theme';
import { GlassCard } from '@/components/ui/glass-card';
import { SafeNestBrandBadge } from '@/components/ui/safenest-brand';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';

const RINGTONE_SOURCE = require('../../assets/audio/ringtone.mp3');

const PRESET_CALLERS = [
  { name: 'Mom', phone: '+91 98765 43210' },
  { name: 'Dad', phone: '+91 98450 12345' },
  { name: 'Police Helpline', phone: '112' },
  { name: 'Office Security Desk', phone: '+91 80 2345 6789' },
];

export default function FakeCallScreen() {
  const router = useRouter();

  // Configuration
  const [callerName, setCallerName] = useState('Mom');
  const [callerNumber, setCallerNumber] = useState('+91 98765 43210');
  const [delaySeconds, setDelaySeconds] = useState(5);

  // Call simulation states
  const [countingDown, setCountingDown] = useState(false);
  const [countdownRemaining, setCountdownRemaining] = useState(0);
  const [incomingActive, setIncomingActive] = useState(false);
  const [callConnected, setCallConnected] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaker, setIsSpeaker] = useState(false);

  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const inCallIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringtonePlayerRef = useRef<AudioPlayer | null>(null);

  function stopRingtoneAndVibration() {
    const player = ringtonePlayerRef.current;
    if (player) {
      try {
        player.loop = false;
        player.pause();
        void player.seekTo(0);
      } catch {
        // Safe fallback if player already released
      }
    }
    if (Platform.OS !== 'web') {
      Vibration.cancel();
    }
  }

  useEffect(() => {
    void setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: false,
      interruptionMode: 'duckOthers',
    }).catch(() => {});

    try {
      const player = createAudioPlayer(RINGTONE_SOURCE);
      player.loop = true;
      player.volume = 1.0;
      ringtonePlayerRef.current = player;
    } catch {
      ringtonePlayerRef.current = null;
    }

    return () => {
      if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
      if (inCallIntervalRef.current) clearInterval(inCallIntervalRef.current);
      const player = ringtonePlayerRef.current;
      ringtonePlayerRef.current = null;
      if (player) {
        try {
          player.pause();
          player.remove();
        } catch {
          // Ignore on unmount
        }
      }
      if (Platform.OS !== 'web') Vibration.cancel();
    };
  }, []);

  function handleScheduleCall(seconds: number) {
    if (seconds <= 0) {
      triggerIncoming();
      return;
    }

    setDelaySeconds(seconds);
    setCountdownRemaining(seconds);
    setCountingDown(true);

    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);

    let remaining = seconds;
    countdownIntervalRef.current = setInterval(() => {
      remaining -= 1;
      setCountdownRemaining(remaining);
      if (remaining <= 0) {
        if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
        setCountingDown(false);
        triggerIncoming();
      }
    }, 1000);
  }

  function triggerIncoming() {
    setIncomingActive(true);
    setCallConnected(false);
    setCallDuration(0);

    const player = ringtonePlayerRef.current;
    if (player) {
      try {
        player.loop = true;
        player.volume = 1.0;
        void player.seekTo(0);
        player.play();
      } catch {
        // Quiet fallback if audio playback cannot start
      }
    }

    if (Platform.OS !== 'web') {
      // Periodic ringtone vibration pattern
      Vibration.vibrate([0, 1000, 1000, 1000, 1000, 1000], true);
    }
  }

  function handleAcceptCall() {
    stopRingtoneAndVibration();
    if (Platform.OS !== 'web') {
      Vibration.vibrate(50);
    }
    setIncomingActive(false);
    setCallConnected(true);

    if (inCallIntervalRef.current) clearInterval(inCallIntervalRef.current);
    let seconds = 0;
    inCallIntervalRef.current = setInterval(() => {
      seconds += 1;
      setCallDuration(seconds);
    }, 1000);
  }

  function handleEndCall() {
    stopRingtoneAndVibration();
    if (Platform.OS !== 'web') {
      Vibration.vibrate(100);
    }
    if (inCallIntervalRef.current) clearInterval(inCallIntervalRef.current);
    setIncomingActive(false);
    setCallConnected(false);
    setCallDuration(0);
  }

  function formatTime(totalSecs: number) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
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

        <SafeNestBrandBadge />

        <StatusBadge label="Fake Call" variant="teal" />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Clean Heading */}
        <View style={styles.editorialHeader}>
          <Text style={styles.heading}>Fake Call</Text>
          <Text style={styles.subheading}>
            Trigger a realistic incoming call to step away safely.
          </Text>
        </View>

        {/* Quick Presets */}
        <View style={styles.presetSection}>
          <Text style={styles.sectionLabel}>CALLER PRESET</Text>
          <View style={styles.presetGrid}>
            {PRESET_CALLERS.map((p) => {
              const isSelected = callerName === p.name;
              return (
                <TouchableOpacity
                  key={p.name}
                  style={[styles.presetCard, isSelected && styles.presetCardActive]}
                  onPress={() => {
                    setCallerName(p.name);
                    setCallerNumber(p.phone);
                  }}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name="person-circle-outline"
                    size={22}
                    color={isSelected ? Palette.accentTeal : Palette.textMuted}
                  />
                  <Text style={[styles.presetName, isSelected && styles.presetNameActive]}>{p.name}</Text>
                  <Text style={styles.presetPhone}>{p.phone}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* Caller Customization Card */}
        <GlassCard variant="elevated" style={styles.formCard}>
          <Text style={styles.formTitle}>CALLER DETAILS</Text>

          <View style={styles.inputWrapper}>
            <Ionicons name="person" size={16} color={Palette.textMuted} style={styles.inputIcon} />
            <TextInput
              style={styles.input}
              placeholder="Caller name"
              placeholderTextColor={Palette.textMuted}
              value={callerName}
              onChangeText={setCallerName}
            />
          </View>

          <View style={styles.inputWrapper}>
            <Ionicons name="call" size={16} color={Palette.textMuted} style={styles.inputIcon} />
            <TextInput
              style={styles.input}
              placeholder="Phone number"
              placeholderTextColor={Palette.textMuted}
              value={callerNumber}
              onChangeText={setCallerNumber}
              keyboardType="phone-pad"
            />
          </View>
        </GlassCard>

        {/* Trigger Delays */}
        <View style={styles.delaySection}>
          <Text style={styles.sectionLabel}>DELAY</Text>
          <View style={styles.delayRow}>
            {[
              { label: 'Instant', secs: 0 },
              { label: 'In 5s', secs: 5 },
              { label: 'In 15s', secs: 15 },
              { label: 'In 30s', secs: 30 },
            ].map((d) => (
              <TouchableOpacity
                key={d.label}
                style={[styles.delayPill, delaySeconds === d.secs && styles.delayPillActive]}
                onPress={() => handleScheduleCall(d.secs)}
                activeOpacity={0.8}
              >
                <Text style={[styles.delayPillText, delaySeconds === d.secs && styles.delayPillTextActive]}>
                  {d.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Direct Trigger Button */}
        <TacticalButton
          label={countingDown ? `Ringing in ${countdownRemaining}s (Cancel)` : 'Call Now'}
          variant={countingDown ? 'secondary' : 'primary'}
          icon={<Ionicons name="call" size={16} color={countingDown ? Palette.textPrimary : '#FFFFFF'} />}
          onPress={() => {
            if (countingDown) {
              if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
              setCountingDown(false);
            } else {
              handleScheduleCall(0);
            }
          }}
          style={styles.triggerBtn}
        />
      </ScrollView>

      {/* FULL-SCREEN INCOMING CALL MODAL */}
      <Modal visible={incomingActive} animationType="slide" transparent={false}>
        <View style={styles.callScreen}>
          {/* Top Status */}
          <View style={styles.callTopArea}>
            <Text style={styles.callStatusText}>Incoming Call</Text>
            <Text style={styles.callName}>{callerName}</Text>
            <Text style={styles.callNumber}>{callerNumber}</Text>
          </View>

          {/* Caller Avatar */}
          <View style={styles.callAvatarWrap}>
            <View style={styles.callAvatarGlow} />
            <View style={styles.callAvatarCore}>
              <Ionicons name="person" size={54} color="#FFFFFF" />
            </View>
          </View>

          {/* Bottom Actions */}
          <View style={styles.callBottomRow}>
            {/* Decline */}
            <TouchableOpacity style={styles.declineBtn} onPress={handleEndCall} activeOpacity={0.8}>
              <Ionicons name="call" size={28} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
              <Text style={styles.btnSub}>Decline</Text>
            </TouchableOpacity>

            {/* Accept */}
            <TouchableOpacity style={styles.acceptBtn} onPress={handleAcceptCall} activeOpacity={0.8}>
              <Ionicons name="call" size={28} color="#FFFFFF" />
              <Text style={styles.btnSub}>Accept</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* FULL-SCREEN ACTIVE IN-CALL MODAL */}
      <Modal visible={callConnected} animationType="fade" transparent={false}>
        <View style={styles.callScreen}>
          {/* Top Area */}
          <View style={styles.callTopArea}>
            <Text style={styles.callName}>{callerName}</Text>
            <Text style={styles.callTimerText}>{formatTime(callDuration)}</Text>
          </View>

          {/* In-Call Keypad / Controls */}
          <View style={styles.inCallGrid}>
            <TouchableOpacity
              style={[styles.inCallTile, isMuted && styles.inCallTileActive]}
              onPress={() => setIsMuted(!isMuted)}
            >
              <Ionicons name={isMuted ? 'mic-off' : 'mic'} size={24} color="#FFFFFF" />
              <Text style={styles.inCallTileText}>{isMuted ? 'Unmute' : 'Mute'}</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.inCallTile}>
              <Ionicons name="keypad" size={24} color="#FFFFFF" />
              <Text style={styles.inCallTileText}>Keypad</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.inCallTile, isSpeaker && styles.inCallTileActive]}
              onPress={() => setIsSpeaker(!isSpeaker)}
            >
              <Ionicons name={isSpeaker ? 'volume-high' : 'volume-medium'} size={24} color="#FFFFFF" />
              <Text style={styles.inCallTileText}>Speaker</Text>
            </TouchableOpacity>
          </View>

          {/* End Call Button */}
          <View style={styles.endCallWrap}>
            <TouchableOpacity style={styles.declineBtn} onPress={handleEndCall} activeOpacity={0.8}>
              <Ionicons name="call" size={28} color="#FFFFFF" style={{ transform: [{ rotate: '135deg' }] }} />
              <Text style={styles.btnSub}>End Call</Text>
            </TouchableOpacity>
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
  presetSection: {
    marginBottom: Spacing.three,
  },
  sectionLabel: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 8,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetCard: {
    width: '48.5%',
    padding: Spacing.three,
    borderRadius: Radius.md,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    gap: 2,
  },
  presetCardActive: {
    backgroundColor: Palette.accentTealSoft,
    borderColor: Palette.accentTeal,
  },
  presetName: {
    color: Palette.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    marginTop: 4,
  },
  presetNameActive: {
    color: Palette.accentTealDark,
  },
  presetPhone: {
    color: Palette.textMuted,
    fontSize: 11,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  formCard: {
    padding: Spacing.three,
    marginBottom: Spacing.three,
  },
  formTitle: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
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
  delaySection: {
    marginBottom: Spacing.four,
  },
  delayRow: {
    flexDirection: 'row',
    gap: 8,
  },
  delayPill: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    alignItems: 'center',
  },
  delayPillActive: {
    backgroundColor: Palette.accentLimeSoft,
    borderColor: Palette.accentLime,
  },
  delayPillText: {
    color: Palette.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  delayPillTextActive: {
    color: Palette.accentLimeDark,
  },
  triggerBtn: {
    minHeight: 48,
  },

  // CALL SIMULATION SCREENS
  callScreen: {
    flex: 1,
    backgroundColor: '#0F1218',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 80,
    paddingHorizontal: Spacing.four,
  },
  callTopArea: {
    alignItems: 'center',
  },
  callStatusText: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: 14,
    marginBottom: 8,
    letterSpacing: 1,
  },
  callName: {
    color: '#FFFFFF',
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: -0.5,
    marginBottom: 4,
  },
  callNumber: {
    color: 'rgba(255, 255, 255, 0.7)',
    fontSize: 15,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  callTimerText: {
    color: Palette.accentLime,
    fontSize: 18,
    fontWeight: '700',
    marginTop: 6,
    letterSpacing: 1,
  },
  callAvatarWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  callAvatarGlow: {
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    position: 'absolute',
  },
  callAvatarCore: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: '#262D3D',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.15)',
  },
  callBottomRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    width: '100%',
    paddingHorizontal: 20,
  },
  declineBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#EF4444',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 10,
    elevation: 4,
  },
  acceptBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#10B981',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#10B981',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.4,
    shadowRadius: 10,
    elevation: 4,
  },
  btnSub: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    marginTop: 2,
  },
  inCallGrid: {
    flexDirection: 'row',
    gap: 20,
  },
  inCallTile: {
    width: 74,
    height: 74,
    borderRadius: 37,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  inCallTileActive: {
    backgroundColor: '#FFFFFF',
  },
  inCallTileText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '600',
  },
  endCallWrap: {
    alignItems: 'center',
  },
});
