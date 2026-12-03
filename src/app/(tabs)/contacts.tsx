import React, { useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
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
  fetchContactsFromCloud,
  syncContactsToCloud,
  TrustedContact,
} from '@/lib/safety-service';

type Contact = TrustedContact;

const STORAGE_KEY = 'safenest_trusted_contacts';

export default function ContactsScreen() {
  const router = useRouter();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [nameFocused, setNameFocused] = useState(false);
  const [phoneFocused, setPhoneFocused] = useState(false);

  useEffect(() => {
    async function loadContacts() {
      try {
        let currentContacts: Contact[] = [];
        const saved = await SecureStore.getItemAsync(STORAGE_KEY);
        if (saved) {
          currentContacts = JSON.parse(saved) as Contact[];
          setContacts(currentContacts);
        }

        // Cloud sync with Firebase Realtime Database if authenticated
        if (auth.currentUser) {
          const cloudContacts = await fetchContactsFromCloud(auth.currentUser.uid);
          if (cloudContacts && cloudContacts.length > 0) {
            const map = new Map<string, Contact>();
            currentContacts.forEach((c) => map.set(c.phone, c));
            cloudContacts.forEach((c) => map.set(c.phone, c));
            const merged = Array.from(map.values());
            setContacts(merged);
            await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(merged));
          }
        }
      } catch {
        Alert.alert('Storage', 'Could not load saved contacts from secure storage.');
      } finally {
        setLoaded(true);
      }
    }

    void loadContacts();
  }, []);

  async function saveContacts(next: Contact[]) {
    try {
      await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(next));
      setContacts(next);
      if (auth.currentUser) {
        void syncContactsToCloud(auth.currentUser.uid, next);
      }
    } catch {
      Alert.alert('Storage Error', 'Could not save contacts to secure storage.');
    }
  }

  async function addContact() {
    const cleanName = name.trim();
    const cleanPhone = phone.trim();

    if (!cleanName || !cleanPhone) {
      Alert.alert('Missing Details', 'Please enter both a contact name and phone number.');
      return;
    }

    if (cleanPhone.length < 5) {
      Alert.alert('Invalid Number', 'Please enter a valid phone number (at least 5 digits).');
      return;
    }

    setAdding(true);
    const next: Contact[] = [
      ...contacts,
      {
        id: Date.now().toString(),
        name: cleanName,
        phone: cleanPhone,
        selectedForSOS: true,
        consentConfirmed: true,
      },
    ];

    await saveContacts(next);
    setName('');
    setPhone('');
    setAdding(false);
  }

  function toggleContactSelected(id: string) {
    const next = contacts.map((c) =>
      c.id === id ? { ...c, selectedForSOS: c.selectedForSOS === false } : c
    );
    void saveContacts(next);
  }

  function removeContact(id: string, contactName: string) {
    Alert.alert(
      `Remove ${contactName}?`,
      'This person will no longer receive emergency dispatch alerts or telemetry from your device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            void saveContacts(contacts.filter((c) => c.id !== id));
          },
        },
      ]
    );
  }

  async function callContact(phoneNumber: string) {
    const url = `tel:${phoneNumber}`;
    try {
      const canOpen = await Linking.canOpenURL(url);
      if (canOpen) {
        await Linking.openURL(url);
      } else {
        Alert.alert('Direct Call', `Calling ${phoneNumber}`);
      }
    } catch {
      Alert.alert('Call Error', `Could not initiate call to ${phoneNumber}`);
    }
  }

  async function testAlertContact(contactItem: Contact) {
    const msg = `SafeNest Alert Test: Hi ${contactItem.name}, this is a verified safety test from my SafeNest emergency app. You are registered in my Safe Circle.`;
    const smsUrl = `sms:${contactItem.phone}?body=${encodeURIComponent(msg)}`;
    try {
      const canOpen = await Linking.canOpenURL(smsUrl);
      if (canOpen) {
        await Linking.openURL(smsUrl);
      } else {
        Alert.alert('Simulated Alert', `Simulated SMS dispatched to ${contactItem.name} (${contactItem.phone}):\n\n"${msg}"`);
      }
    } catch {
      Alert.alert('Simulated Alert', `Simulated SMS dispatched to ${contactItem.name} (${contactItem.phone})`);
    }
  }

  function getInitials(fullName: string) {
    const parts = fullName.trim().split(' ');
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return fullName.substring(0, 2).toUpperCase();
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.content}>
        {/* Top Navigation & Status Bar */}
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
            <SafeNestBrandBadge variant="header" label="Safe Circle" logoSize={24} />
          </View>

          <StatusBadge
            label={`${contacts.length} Saved`}
            variant={contacts.length > 0 ? 'lime' : 'neutral'}
            pulse={contacts.length > 0}
          />
        </View>

        {/* Clean Header */}
        <View style={styles.editorialHeader}>
          <Text style={styles.heading}>Safe Circle</Text>
          <Text style={styles.subheading}>
            Trusted contacts alerted during SOS and safety watches.
          </Text>
        </View>

        {/* Add Contact Card */}
        <GlassCard variant="elevated" style={styles.addCard}>
          <View style={styles.addCardHeader}>
            <Ionicons name="person-add-outline" size={15} color={Palette.accentLime} />
            <Text style={styles.addCardTitle}>ADD CONTACT</Text>
          </View>

          <View style={[styles.inputRow, nameFocused && styles.inputRowFocused]}>
            <Ionicons name="person-outline" size={16} color={nameFocused ? Palette.accentLime : Palette.textMuted} style={styles.inputIcon} />
            <TextInput
              style={styles.input}
              placeholder="Full name"
              placeholderTextColor={Palette.textMuted}
              value={name}
              onChangeText={setName}
              onFocus={() => setNameFocused(true)}
              onBlur={() => setNameFocused(false)}
              autoCorrect={false}
            />
          </View>

          <View style={[styles.inputRow, phoneFocused && styles.inputRowFocused]}>
            <Ionicons name="call-outline" size={16} color={phoneFocused ? Palette.accentLime : Palette.textMuted} style={styles.inputIcon} />
            <TextInput
              style={styles.input}
              placeholder="Phone number"
              placeholderTextColor={Palette.textMuted}
              keyboardType="phone-pad"
              value={phone}
              onChangeText={setPhone}
              onFocus={() => setPhoneFocused(true)}
              onBlur={() => setPhoneFocused(false)}
            />
          </View>

          <TacticalButton
            label="Add Contact"
            variant="primary"
            icon={<Ionicons name="shield-checkmark" size={16} color="#FFFFFF" />}
            onPress={addContact}
            loading={adding}
            style={styles.addBtn}
          />
        </GlassCard>

        {/* Contact List */}
        <FlatList
          data={contacts}
          keyExtractor={(item) => item.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          ListHeaderComponent={
            contacts.length > 0 ? (
              <View style={styles.listHeaderRow}>
                <Text style={styles.listHeaderTitle}>CONTACTS ({contacts.length})</Text>
                <Text style={styles.listHeaderMeta}>SOS SELECTION</Text>
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            loaded ? (
              <GlassCard style={styles.emptyCard}>
                <View style={styles.emptyIconOrb}>
                  <Ionicons name="heart-outline" size={28} color={Palette.accentLime} />
                </View>
                <Text style={styles.emptyTitle}>No contacts added yet</Text>
                <Text style={styles.emptyDesc}>
                  Add trusted family or friends to notify with your live location during emergencies.
                </Text>
              </GlassCard>
            ) : undefined
          }
          renderItem={({ item }) => {
            const isSelected = item.selectedForSOS !== false;
            return (
            <GlassCard variant="default" style={styles.contactCard}>
              <View style={styles.contactTopRow}>
                <View style={styles.avatarOrb}>
                  <Text style={styles.avatarText}>{getInitials(item.name)}</Text>
                </View>

                <View style={styles.contactInfo}>
                  <Text style={styles.contactName}>{item.name}</Text>
                  <Text style={styles.contactPhone}>{item.phone}</Text>
                </View>

                <TouchableOpacity
                  style={[styles.selectPill, isSelected && styles.selectPillActive]}
                  onPress={() => toggleContactSelected(item.id)}
                  accessible={true}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: isSelected }}
                  accessibilityLabel={`Include ${item.name} in SOS and arrival alerts`}
                >
                  <Ionicons
                    name={isSelected ? 'checkmark-circle' : 'ellipse-outline'}
                    size={15}
                    color={isSelected ? Palette.accentLime : Palette.textMuted}
                  />
                  <Text style={[styles.selectPillText, isSelected && styles.selectPillTextActive]}>
                    {isSelected ? 'Selected' : 'Paused'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.deleteBtn}
                  onPress={() => removeContact(item.id, item.name)}
                  accessible={true}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${item.name}`}
                >
                  <Ionicons name="trash-outline" size={16} color={Palette.textMuted} />
                </TouchableOpacity>
              </View>

              <View style={styles.contactActionsRow}>
                <TouchableOpacity
                  style={styles.contactActionBtn}
                  onPress={() => callContact(item.phone)}
                  activeOpacity={0.8}
                >
                  <Ionicons name="call" size={13} color={Palette.textPrimary} />
                  <Text style={styles.contactActionText}>Call</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.contactActionBtn, styles.testAlertBtn]}
                  onPress={() => testAlertContact(item)}
                  activeOpacity={0.8}
                >
                  <Ionicons name="send" size={13} color={Palette.accentLime} />
                  <Text style={[styles.contactActionText, { color: Palette.accentLime }]}>Test SMS</Text>
                </TouchableOpacity>
              </View>
            </GlassCard>
          );}}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
  },
  content: {
    flex: 1,
    paddingHorizontal: Spacing.four,
    paddingTop: Platform.select({ ios: 60, android: 45 }) ?? 45,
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
  brandOrb: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: Palette.accentLimeSoft,
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandTitle: {
    color: Palette.textPrimary,
    fontSize: 12,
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
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: -0.8,
    lineHeight: 38,
    marginBottom: 8,
  },
  subheading: {
    color: Palette.textSecondary,
    fontSize: 13,
    lineHeight: 20,
  },
  addCard: {
    marginBottom: Spacing.four,
    padding: Spacing.three,
  },
  addCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: Spacing.two,
  },
  addCardTitle: {
    color: Palette.accentLime,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Palette.bgSecondary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    paddingHorizontal: 12,
    marginBottom: 10,
  },
  inputRowFocused: {
    borderColor: Palette.accentLime,
    backgroundColor: Palette.accentLimeSoft,
  },
  inputIcon: {
    marginRight: 8,
  },
  input: {
    flex: 1,
    color: Palette.textPrimary,
    paddingVertical: 12,
    fontSize: 14,
  },
  addBtn: {
    marginTop: 2,
    minHeight: 46,
  },
  listContent: {
    paddingBottom: 110,
    gap: 10,
  },
  listHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.two,
    marginTop: Spacing.two,
  },
  listHeaderTitle: {
    color: Palette.textSecondary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  listHeaderMeta: {
    color: Palette.textMuted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
  contactCard: {
    padding: Spacing.three,
  },
  contactTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: Spacing.two,
  },
  avatarOrb: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1.5,
    borderColor: Palette.borderHighlight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: Palette.accentLime,
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  contactInfo: {
    flex: 1,
  },
  contactName: {
    color: Palette.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  contactPhone: {
    color: Palette.textSecondary,
    fontSize: 13,
    marginTop: 2,
    fontFamily: Platform.select({ ios: 'Courier', default: 'monospace' }),
  },
  deleteBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Palette.bgSecondary,
  },
  selectPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 5,
    paddingHorizontal: 9,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgSecondary,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  selectPillActive: {
    backgroundColor: Palette.accentLimeSoft,
    borderColor: Palette.borderHighlight,
  },
  selectPillText: {
    color: Palette.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  selectPillTextActive: {
    color: Palette.accentLime,
  },
  contactActionsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  contactActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: Radius.sm,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  testAlertBtn: {
    backgroundColor: Palette.accentLimeSoft,
    borderColor: Palette.borderHighlight,
  },
  contactActionText: {
    color: Palette.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  emptyCard: {
    alignItems: 'center',
    padding: Spacing.five,
    marginTop: Spacing.two,
  },
  emptyIconOrb: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: Palette.accentLimeSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.three,
  },
  emptyTitle: {
    color: Palette.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 6,
  },
  emptyDesc: {
    color: Palette.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
});
