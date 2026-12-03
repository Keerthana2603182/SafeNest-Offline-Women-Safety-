import React from 'react';
import { Image, ImageStyle, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { Palette, Radius } from '@/constants/theme';

const SAFENEST_LOGO = require('../../../assets/images/logo.png');

interface SafeNestLogoProps {
  size?: number;
  style?: StyleProp<ImageStyle>;
}

/**
 * Renders the official SafeNest emblem (shield, woman silhouette, and location-pin mark).
 */
export function SafeNestLogo({ size = 24, style }: SafeNestLogoProps) {
  return (
    <Image
      source={SAFENEST_LOGO}
      style={[{ width: size, height: size }, style]}
      resizeMode="contain"
      accessibilityLabel="SafeNest logo"
    />
  );
}

interface SafeNestBrandBadgeProps {
  label?: string;
  variant?: 'pill' | 'header';
  logoSize?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Renders the unified SafeNest brand lockup (emblem + wordmark) for headers and navigation bars.
 */
export function SafeNestBrandBadge({
  label = 'SAFENEST',
  variant = 'pill',
  logoSize = 20,
  style,
}: SafeNestBrandBadgeProps) {
  if (variant === 'header') {
    return (
      <View style={[styles.headerRow, style]}>
        <SafeNestLogo size={logoSize} />
        <Text style={styles.headerText}>{label}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.pill, style]}>
      <SafeNestLogo size={logoSize} />
      <Text style={styles.pillText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerText: {
    color: Palette.textPrimary,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1.8,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: Radius.full,
    backgroundColor: Palette.bgIvory,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
  },
  pillText: {
    color: Palette.textPrimary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
});
