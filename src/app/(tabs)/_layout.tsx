import React from 'react';
import { Platform, View } from 'react-native';
import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Palette } from '@/constants/theme';

type IoniconsName = React.ComponentProps<typeof Ionicons>['name'];

const ICON_OUTLINE_MAP: Partial<Record<string, IoniconsName>> = {
  'shield-sharp': 'shield-outline',
  'navigate': 'navigate-outline',
  'people': 'people-outline',
  'book': 'book-outline',
  'person-circle': 'person-circle-outline',
};

function TabIcon({
  name,
  focused,
}: {
  name: IoniconsName;
  focused: boolean;
}) {
  const outlineName = ICON_OUTLINE_MAP[name] ?? name;
  return (
    <View
      style={{
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: 2,
      }}
    >
      <Ionicons
        name={focused ? name : outlineName}
        size={22}
        color={focused ? Palette.accentLime : Palette.textMuted}
      />
    </View>
  );
}

export default function TabLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: Palette.bgSurface,
          borderTopWidth: 1,
          borderTopColor: Palette.borderSubtle,
          height: Platform.select({ ios: 85, android: 68 }) ?? 68,
          paddingBottom: Platform.select({ ios: 28, android: 10 }) ?? 10,
          paddingTop: 8,
          elevation: 6,
          shadowColor: '#191C21',
          shadowOffset: { width: 0, height: -2 },
          shadowOpacity: 0.05,
          shadowRadius: 8,
        },
        tabBarActiveTintColor: Palette.accentLime,
        tabBarInactiveTintColor: Palette.textMuted,
        tabBarLabelStyle: {
          fontSize: 10,
          fontWeight: '700',
          letterSpacing: 0.5,
          marginTop: 2,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Command',
          tabBarIcon: ({ focused }) => (
            <TabIcon name="shield-sharp" focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="location"
        options={{
          title: 'Live GPS',
          tabBarIcon: ({ focused }) => (
            <TabIcon name="navigate" focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="contacts"
        options={{
          title: 'Safe Circle',
          tabBarIcon: ({ focused }) => (
            <TabIcon name="people" focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="explore"
        options={{
          title: 'Protocols',
          tabBarIcon: ({ focused }) => (
            <TabIcon name="book" focused={focused} />
          ),
        }}
      />
      <Tabs.Screen
        name="account"
        options={{
          title: 'Profile',
          tabBarIcon: ({ focused }) => (
            <TabIcon name="person-circle" focused={focused} />
          ),
        }}
      />
    </Tabs>
  );
}
