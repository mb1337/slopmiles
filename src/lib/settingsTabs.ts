export type SettingsTab = 'general' | 'coach' | 'notifications' | 'connection';

/** The settings pages: listed under Settings in the sidebar when wide, and as tabs otherwise. */
export const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string; href: string }> = [
  { id: 'general', label: 'Profile', href: '/settings' },
  { id: 'coach', label: 'Coach', href: '/settings/coach' },
  { id: 'notifications', label: 'Notifications', href: '/settings/notifications' },
  { id: 'connection', label: 'Connection', href: '/settings/connection' },
];
