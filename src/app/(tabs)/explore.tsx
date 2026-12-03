import React, { useState } from 'react';
import {
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

import { GlassCard } from '@/components/ui/glass-card';
import { SafeNestBrandBadge } from '@/components/ui/safenest-brand';
import { StatusBadge } from '@/components/ui/status-badge';
import { TacticalButton } from '@/components/ui/tactical-button';
import { Palette, Radius, Spacing } from '@/constants/theme';

interface Protocol {
  id: string;
  code: string;
  title: string;
  category: 'threat' | 'transit' | 'defense' | 'medical';
  badge: string;
  badgeVariant: 'coral' | 'lime' | 'teal' | 'warning';
  summary: string;
  actionCallout: string;
  steps: {
    num: string;
    action: string;
    detail: string;
  }[];
  hotline?: {
    name: string;
    number: string;
  };
}

const PROTOCOLS: Protocol[] = [
  {
    id: 'stalker',
    code: 'GUIDE 01',
    title: 'If You Are Being Followed',
    category: 'threat',
    badge: 'URGENT',
    badgeVariant: 'coral',
    summary: 'Steps to stay safe if someone is following you on foot or in a vehicle.',
    actionCallout: 'Never go home or enter isolated areas while someone is following you.',
    steps: [
      {
        num: '01',
        action: 'Check if You Are Followed',
        detail: 'Cross the street or make three deliberate turns. If they mirror your path, move toward a busy area.',
      },
      {
        num: '02',
        action: 'Go to a Busy Public Place',
        detail: 'Head into an open store, pharmacy, hotel lobby, cafe, or police/transit station with staff around.',
      },
      {
        num: '03',
        action: 'Start SOS or Live Sharing',
        detail: 'Send your live location link to your Safe Circle from the Home or Live GPS screen.',
      },
      {
        num: '04',
        action: 'Speak Up Loudly',
        detail: 'If approached, shout firmly "Step back — stay away!" to draw attention from nearby people.',
      },
    ],
    hotline: {
      name: 'National Emergency',
      number: '112',
    },
  },
  {
    id: 'rideshare',
    code: 'GUIDE 02',
    title: 'Rideshare & Cab Safety',
    category: 'transit',
    badge: 'TRANSIT',
    badgeVariant: 'teal',
    summary: 'Quick checks before and during a cab or rideshare trip.',
    actionCallout: 'Always make sure the driver confirms your name before you get in.',
    steps: [
      {
        num: '01',
        action: 'Match the Vehicle',
        detail: 'Check the license plate, car model, and driver photo before opening the door.',
      },
      {
        num: '02',
        action: 'Verify Your Name',
        detail: 'Ask "Who are you here to pick up?" rather than giving your name first.',
      },
      {
        num: '03',
        action: 'Check Door Locks',
        detail: 'Verify that the rear door opens normally from the inside after getting in.',
      },
      {
        num: '04',
        action: 'Start Arrival Watch or Journey Mode',
        detail: 'Set an expected arrival time so your trusted contacts are notified if you do not check in.',
      },
    ],
  },
  {
    id: 'defense',
    code: 'GUIDE 03',
    title: 'Personal Self-Defense',
    category: 'defense',
    badge: 'DEFENSE',
    badgeVariant: 'warning',
    summary: 'Core habits to create distance and escape a threatening situation.',
    actionCallout: 'Your only goal is to create space and get away safely.',
    steps: [
      {
        num: '01',
        action: 'Keep Distance',
        detail: 'Keep at least two arms lengths between you and the person, with open hands ready at chest level.',
      },
      {
        num: '02',
        action: 'Target Vulnerable Areas',
        detail: 'If grabbed, strike eyes, nose, throat, or groin, or stomp firmly on the instep to break free.',
      },
      {
        num: '03',
        action: 'Trigger the Alarm',
        detail: 'Use SOS on the Home screen to sound the loud alarm and notify contacts.',
      },
      {
        num: '04',
        action: 'Shout for Help Clearly',
        detail: 'Yelling specific words like "Call 112!" or "Fire!" quickly gets bystanders to look and intervene.',
      },
    ],
  },
  {
    id: 'medical',
    code: 'GUIDE 04',
    title: 'Emergency First Aid',
    category: 'medical',
    badge: 'FIRST AID',
    badgeVariant: 'lime',
    summary: 'Immediate steps for severe bleeding, fainting, or medical emergencies.',
    actionCallout: 'Firm direct pressure stops most severe bleeding.',
    steps: [
      {
        num: '01',
        action: 'Stop Bleeding',
        detail: 'Press firmly on the wound with clean cloth or gauze and hold steady pressure.',
      },
      {
        num: '02',
        action: 'Recovery Position',
        detail: 'If someone is unconscious but breathing normally, gently roll them onto their side to keep airways clear.',
      },
      {
        num: '03',
        action: 'Share Your Coordinates',
        detail: 'Copy or read your coordinates from the Live GPS screen to emergency responders.',
      },
    ],
    hotline: {
      name: 'Ambulance Helpline',
      number: '108',
    },
  },
];

type CategoryFilter = 'all' | 'threat' | 'transit' | 'defense' | 'medical';

export default function ExploreScreen() {
  const router = useRouter();
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>('stalker');

  const filteredProtocols = PROTOCOLS.filter((p) => {
    if (selectedCategory === 'all') return true;
    return p.category === selectedCategory;
  });

  function toggleExpand(id: string) {
    setExpandedId((prev) => (prev === id ? null : id));
  }

  function handleCallHotline(number: string) {
    Linking.openURL(`tel:${number}`);
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      {/* Top Header */}
      <View style={styles.headerRow}>
        <View style={styles.brandRow}>
          {router.canGoBack() && (
            <TouchableOpacity
              style={styles.backButton}
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel="Go back"
            >
              <Ionicons name="chevron-back" size={16} color={Palette.textPrimary} />
            </TouchableOpacity>
          )}
          <SafeNestBrandBadge variant="header" label="Safety Guides" logoSize={24} />
        </View>

        <StatusBadge label="Available Offline" variant="lime" />
      </View>

      {/* Clean Header */}
      <View style={styles.titleSection}>
        <Text style={styles.headline}>Safety Protocols</Text>
        <Text style={styles.subtitle}>
          Practical step-by-step guides and direct emergency numbers, saved offline.
        </Text>
      </View>

      {/* Safe Arrival Shortcut */}
      <GlassCard variant="active" style={styles.drillBanner}>
        <View style={styles.drillBannerContent}>
          <View style={styles.drillIconWrapper}>
            <Ionicons name="timer-outline" size={24} color={Palette.accentLime} />
          </View>
          <View style={styles.drillTextWrapper}>
            <Text style={styles.drillTitle}>Safe Arrival Watch</Text>
            <Text style={styles.drillSubtitle}>Set a check-in timer before heading out solo.</Text>
          </View>
        </View>
        <TacticalButton
          label="Start Arrival Watch"
          variant="primary"
          onPress={() => router.push('/timer')}
          style={styles.drillButton}
        />
      </GlassCard>

      {/* Filter Category Chips */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterBar}
      >
        <TouchableOpacity
          style={[styles.filterChip, selectedCategory === 'all' && styles.filterChipActive]}
          onPress={() => setSelectedCategory('all')}
        >
          <Text style={[styles.filterChipText, selectedCategory === 'all' && styles.filterChipTextActive]}>
            All
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.filterChip, selectedCategory === 'threat' && styles.filterChipActive]}
          onPress={() => setSelectedCategory('threat')}
        >
          <Text style={[styles.filterChipText, selectedCategory === 'threat' && styles.filterChipTextActive]}>
            Stalker Safety
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.filterChip, selectedCategory === 'transit' && styles.filterChipActive]}
          onPress={() => setSelectedCategory('transit')}
        >
          <Text style={[styles.filterChipText, selectedCategory === 'transit' && styles.filterChipTextActive]}>
            Rideshare
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.filterChip, selectedCategory === 'defense' && styles.filterChipActive]}
          onPress={() => setSelectedCategory('defense')}
        >
          <Text style={[styles.filterChipText, selectedCategory === 'defense' && styles.filterChipTextActive]}>
            Self-Defense
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.filterChip, selectedCategory === 'medical' && styles.filterChipActive]}
          onPress={() => setSelectedCategory('medical')}
        >
          <Text style={[styles.filterChipText, selectedCategory === 'medical' && styles.filterChipTextActive]}>
            First Aid
          </Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Protocols List */}
      <View style={styles.protocolsList}>
        {filteredProtocols.map((protocol) => {
          const isExpanded = expandedId === protocol.id;

          return (
            <GlassCard
              key={protocol.id}
              variant={isExpanded ? 'elevated' : 'default'}
              style={styles.protocolCard}
            >
              <TouchableOpacity
                onPress={() => toggleExpand(protocol.id)}
                activeOpacity={0.8}
                style={styles.protocolHeader}
              >
                <View style={styles.protocolTopRow}>
                  <Text style={styles.protocolCode}>{protocol.code}</Text>
                  <StatusBadge
                    label={protocol.badge}
                    variant={protocol.badgeVariant}
                  />
                </View>

                <Text style={styles.protocolTitle}>{protocol.title}</Text>
                <Text style={styles.protocolSummary}>{protocol.summary}</Text>

                <View style={styles.expandRow}>
                  <Text style={styles.expandActionText}>
                    {isExpanded ? 'Hide Steps' : 'View Steps'}
                  </Text>
                  <Ionicons
                    name={isExpanded ? 'chevron-up' : 'chevron-down'}
                    size={16}
                    color={Palette.accentLime}
                  />
                </View>
              </TouchableOpacity>

              {isExpanded && (
                <View style={styles.expandedContent}>
                  <View style={styles.calloutCard}>
                    <Ionicons name="warning-outline" size={16} color={Palette.accentCoral} />
                    <Text style={styles.calloutText}>{protocol.actionCallout}</Text>
                  </View>

                  <View style={styles.stepsContainer}>
                    {protocol.steps.map((step) => (
                      <View key={step.num} style={styles.stepItem}>
                        <View style={styles.stepBadge}>
                          <Text style={styles.stepNumber}>{step.num}</Text>
                        </View>
                        <View style={styles.stepBody}>
                          <Text style={styles.stepAction}>{step.action}</Text>
                          <Text style={styles.stepDetail}>{step.detail}</Text>
                        </View>
                      </View>
                    ))}
                  </View>

                  {protocol.hotline && (
                    <TouchableOpacity
                      style={styles.hotlineButton}
                      onPress={() => handleCallHotline(protocol.hotline!.number)}
                      activeOpacity={0.8}
                    >
                      <Ionicons name="call" size={16} color={Palette.accentLime} />
                      <Text style={styles.hotlineText}>
                        Call {protocol.hotline.name} ({protocol.hotline.number})
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </GlassCard>
          );
        })}
      </View>

      {/* Emergency Helplines */}
      <GlassCard variant="default" style={styles.hotlinesCard}>
        <View style={styles.hotlinesHeader}>
          <Ionicons name="call" size={18} color={Palette.accentLime} />
          <Text style={styles.hotlinesTitle}>EMERGENCY HELPLINES</Text>
        </View>
        <Text style={styles.hotlinesSubtitle}>
          Tap to dial directly, even without mobile data.
        </Text>

        <View style={styles.hotlineGrid}>
          <TouchableOpacity
            style={styles.hotlineTile}
            onPress={() => handleCallHotline('112')}
          >
            <Text style={styles.hotlineDial}>112</Text>
            <Text style={styles.hotlineDesc}>National SOS</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.hotlineTile}
            onPress={() => handleCallHotline('1091')}
          >
            <Text style={styles.hotlineDial}>1091</Text>
            <Text style={styles.hotlineDesc}>Women Helpline</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.hotlineTile}
            onPress={() => handleCallHotline('108')}
          >
            <Text style={styles.hotlineDial}>108</Text>
            <Text style={styles.hotlineDesc}>Ambulance</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.hotlineTile}
            onPress={() => handleCallHotline('181')}
          >
            <Text style={styles.hotlineDial}>181</Text>
            <Text style={styles.hotlineDesc}>Domestic Help</Text>
          </TouchableOpacity>
        </View>

        <TacticalButton
          label="Find Nearby Help"
          variant="secondary"
          icon={<Ionicons name="location" size={15} color={Palette.accentLime} />}
          onPress={() => router.push('/nearby')}
          style={{ marginTop: 12, minHeight: 44 }}
        />
      </GlassCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Palette.bgPrimary,
  },
  content: {
    paddingHorizontal: Spacing.four,
    paddingTop: 54,
    paddingBottom: Spacing.six,
  },
  headerRow: {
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
  backButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleSection: {
    marginBottom: Spacing.four,
  },
  categoryLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: Palette.accentLime,
    letterSpacing: 1.5,
    marginBottom: 4,
  },
  headline: {
    fontSize: 30,
    fontWeight: '800',
    color: Palette.textPrimary,
    letterSpacing: -0.5,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 13,
    color: Palette.textSecondary,
    lineHeight: 19,
  },
  drillBanner: {
    marginBottom: Spacing.four,
    padding: Spacing.three,
  },
  drillBannerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    marginBottom: Spacing.three,
  },
  drillIconWrapper: {
    width: 44,
    height: 44,
    borderRadius: Radius.md,
    backgroundColor: Palette.accentLimeSoft,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
  },
  drillTextWrapper: {
    flex: 1,
  },
  drillTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: Palette.textPrimary,
    marginBottom: 2,
  },
  drillSubtitle: {
    fontSize: 12,
    color: Palette.textSecondary,
    lineHeight: 16,
  },
  drillButton: {
    height: 44,
  },
  filterBar: {
    gap: 8,
    paddingBottom: Spacing.four,
  },
  filterChip: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgCard,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  filterChipActive: {
    backgroundColor: Palette.accentLimeSoft,
    borderColor: Palette.accentLime,
  },
  filterChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: Palette.textSecondary,
    letterSpacing: 0.6,
  },
  filterChipTextActive: {
    color: Palette.accentLime,
  },
  protocolsList: {
    gap: Spacing.four,
    marginBottom: Spacing.five,
  },
  protocolCard: {
    padding: Spacing.four,
  },
  protocolHeader: {
    gap: 6,
  },
  protocolTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  protocolCode: {
    fontSize: 11,
    fontWeight: '800',
    color: Palette.accentTeal,
    letterSpacing: 1.2,
  },
  protocolTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: Palette.textPrimary,
  },
  protocolSummary: {
    fontSize: 13,
    color: Palette.textSecondary,
    lineHeight: 18,
  },
  expandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: Palette.borderSubtle,
  },
  expandActionText: {
    fontSize: 11,
    fontWeight: '700',
    color: Palette.accentLime,
    letterSpacing: 0.8,
  },
  expandedContent: {
    marginTop: Spacing.three,
    gap: Spacing.three,
  },
  calloutCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: Radius.sm,
    backgroundColor: 'rgba(255, 59, 48, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255, 59, 48, 0.3)',
  },
  calloutText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: Palette.accentCoral,
  },
  stepsContainer: {
    gap: 12,
  },
  stepItem: {
    flexDirection: 'row',
    gap: 12,
  },
  stepBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: Palette.bgElevated,
    borderWidth: 1,
    borderColor: Palette.borderGlass,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 2,
  },
  stepNumber: {
    fontSize: 11,
    fontWeight: '800',
    color: Palette.accentLime,
  },
  stepBody: {
    flex: 1,
    gap: 2,
  },
  stepAction: {
    fontSize: 13,
    fontWeight: '700',
    color: Palette.textPrimary,
  },
  stepDetail: {
    fontSize: 12,
    color: Palette.textSecondary,
    lineHeight: 17,
  },
  hotlineButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    backgroundColor: Palette.bgElevated,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderHighlight,
    marginTop: 4,
  },
  hotlineText: {
    fontSize: 11,
    fontWeight: '800',
    color: Palette.accentLime,
    letterSpacing: 0.8,
  },
  hotlinesCard: {
    padding: Spacing.four,
    marginBottom: Spacing.four,
  },
  hotlinesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  hotlinesTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: Palette.textPrimary,
    letterSpacing: 1.2,
  },
  hotlinesSubtitle: {
    fontSize: 12,
    color: Palette.textSecondary,
    marginBottom: Spacing.three,
  },
  hotlineGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  hotlineTile: {
    flexBasis: '48%',
    flexGrow: 1,
    paddingVertical: 14,
    paddingHorizontal: 12,
    backgroundColor: Palette.bgPrimary,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    alignItems: 'center',
  },
  hotlineDial: {
    fontSize: 18,
    fontWeight: '800',
    color: Palette.accentLime,
    marginBottom: 2,
  },
  hotlineDesc: {
    fontSize: 11,
    color: Palette.textSecondary,
    fontWeight: '600',
  },
  footer: {
    marginTop: Spacing.four,
    alignItems: 'center',
  },
  footerNote: {
    fontSize: 9,
    fontWeight: '700',
    color: Palette.textMuted,
    letterSpacing: 1.2,
    textAlign: 'center',
  },
});
