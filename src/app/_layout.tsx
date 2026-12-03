import { DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';

import { Palette } from '@/constants/theme';
import { ensureAuthenticatedUser } from '@/lib/firebase';
import '@/lib/location-tracking';

const CustomLifestyleTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: Palette.bgPrimary,
    card: Palette.bgSecondary,
    text: Palette.textPrimary,
    border: Palette.borderSubtle,
    primary: Palette.accentLime,
  },
};

export default function RootLayout() {
  useEffect(() => {
    // Proactively initialize persistent authentication session (anonymous or registered)
    void ensureAuthenticatedUser().catch(() => {});
  }, []);

  return (
    <ThemeProvider value={CustomLifestyleTheme}>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: Palette.bgPrimary },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="timer" options={{ headerShown: false }} />
        <Stack.Screen name="track" options={{ headerShown: false }} />
        <Stack.Screen name="nearby" options={{ headerShown: false }} />
        <Stack.Screen name="journey" options={{ headerShown: false }} />
        <Stack.Screen name="fake-call" options={{ headerShown: false }} />
        <Stack.Screen name="history" options={{ headerShown: false }} />
      </Stack>
    </ThemeProvider>
  );
}
