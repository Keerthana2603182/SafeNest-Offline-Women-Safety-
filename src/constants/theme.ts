/**
 * SafeNest Design System — Pinterest-Inspired Futuristic Lifestyle Aesthetic
 * Warm Ivory & Soft Cream Base, Charcoal & Graphite Typography,
 * Muted Mint, Subtle Teal & Silver Accents,
 * Coral / Red reserved exclusively for Emergency SOS actions.
 */

import '@/global.css';
import { Platform } from 'react-native';

export const Palette = {
  // Soft Ivory & Warm Cream Canvas
  bgPrimary: '#FBF9F5',
  bgSecondary: '#F3EFE8',
  bgSurface: '#FFFFFF',
  bgElevated: '#EDE8DF',
  bgCard: 'rgba(255, 255, 255, 0.94)',
  bgGlass: 'rgba(251, 249, 245, 0.88)',
  bgGlassLight: 'rgba(255, 255, 255, 0.65)',
  bgIvory: '#F7F3E7',

  // Deep Charcoal & Graphite Typography
  textPrimary: '#191C21',
  textSecondary: '#4B5162',
  textMuted: '#848C9E',
  textInverse: '#FAF8F5',
  textCharcoal: '#191C21',

  // Warm Peach & Soft Apricot (Signature SafeNest Lifestyle Accent)
  accentPeach: '#FB923C',
  accentPeachDark: '#EA580C',
  accentPeachLight: '#FDBA74',
  accentPeachSoft: 'rgba(251, 146, 60, 0.12)',
  accentPeachGlow: 'rgba(251, 146, 60, 0.28)',

  // Muted Sage / Mint Green (Safe, Guarded & Sentinel Status)
  accentLime: '#059669', // Muted Mint / Emerald
  accentLimeDark: '#047857',
  accentLimeSoft: 'rgba(5, 150, 105, 0.10)',
  accentLimeGlow: 'rgba(5, 150, 105, 0.22)',
  accentGreen: '#059669',

  // Subtle Teal (Live Telemetry & GPS Satellites)
  accentTeal: '#0D9488',
  accentTealDark: '#0F766E',
  accentTealSoft: 'rgba(13, 148, 136, 0.10)',
  accentTealGlow: 'rgba(13, 148, 136, 0.22)',

  // Coral / Red (Exclusively for Emergency SOS)
  accentCoral: '#E11D48',
  accentCoralDark: '#BE123C',
  accentCoralSoft: 'rgba(225, 29, 72, 0.10)',
  accentCoralGlow: 'rgba(225, 29, 72, 0.35)',

  // Muted Silver & Subtle Borders
  borderSubtle: 'rgba(25, 28, 33, 0.08)',
  borderGlass: 'rgba(25, 28, 33, 0.14)',
  borderHighlight: 'rgba(5, 150, 105, 0.30)',
  borderCoral: 'rgba(225, 29, 72, 0.35)',

  // Status Indicators
  online: '#059669',
  offline: '#D97706',
  error: '#E11D48',
  success: '#059669',
};

export const Colors = {
  light: {
    text: Palette.textPrimary,
    background: Palette.bgPrimary,
    backgroundElement: Palette.bgSecondary,
    backgroundSelected: Palette.bgSurface,
    textSecondary: Palette.textSecondary,
  },
  dark: {
    text: Palette.textPrimary,
    background: Palette.bgPrimary,
    backgroundElement: Palette.bgSecondary,
    backgroundSelected: Palette.bgSurface,
    textSecondary: Palette.textSecondary,
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)',
    serif: 'var(--font-serif, Georgia, serif)',
    rounded: 'var(--font-rounded, sans-serif)',
    mono: 'var(--font-mono, monospace)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const Radius = {
  sm: 10,
  md: 16,
  lg: 24,
  xl: 32,
  full: 9999,
} as const;

export const DarkMapStyle = [
  { elementType: 'geometry', stylers: [{ color: '#F3EFE8' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#FBF9F5' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#4B5162' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#191C21' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#0D9488' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#E3EDE6' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#E4DFD5' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#666F80' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#FFE6A5' }] },
  { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#E8E3DA' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#C8E4E9' }] },
];

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 800;
