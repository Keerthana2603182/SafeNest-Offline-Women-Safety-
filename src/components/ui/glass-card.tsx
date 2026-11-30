import React from 'react';
import { StyleSheet, View, ViewProps, ViewStyle } from 'react-native';
import { Palette, Radius, Spacing } from '@/constants/theme';

interface GlassCardProps extends ViewProps {
  variant?: 'default' | 'elevated' | 'active' | 'danger';
  style?: ViewStyle | ViewStyle[];
  children?: React.ReactNode;
}

export function GlassCard({ variant = 'default', style, children, ...rest }: GlassCardProps) {
  const variantStyles = {
    default: styles.default,
    elevated: styles.elevated,
    active: styles.active,
    danger: styles.danger,
  }[variant];

  return (
    <View style={[styles.base, variantStyles, style]} {...rest}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  base: {
    borderRadius: Radius.lg,
    padding: Spacing.three,
    borderWidth: 1,
    borderColor: Palette.borderSubtle,
    backgroundColor: Palette.bgCard,
    overflow: 'hidden',
  },
  default: {
    backgroundColor: Palette.bgCard,
    borderColor: Palette.borderSubtle,
  },
  elevated: {
    backgroundColor: Palette.bgSurface,
    borderColor: Palette.borderGlass,
    shadowColor: '#191C21',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 14,
    elevation: 3,
  },
  active: {
    backgroundColor: 'rgba(5, 150, 105, 0.06)',
    borderColor: Palette.borderHighlight,
  },
  danger: {
    backgroundColor: 'rgba(225, 29, 72, 0.06)',
    borderColor: Palette.borderCoral,
  },
});