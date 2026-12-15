"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { CompanySettings } from "./company-logic";

type Saved = [CompanySettings, (next: CompanySettings) => void];

const CompanySettingsContext = createContext<Saved | null>(null);

/**
 * Settings → Компания values the server loaded from the database (B-06c).
 * Inside it, `useCompanySettings` returns them instead of the device copy,
 * and a save replaces them once the server has stored the new version. With
 * `value` null (the demo) the device copy is used, as in Phase A.
 */
export function CompanySettingsProvider({
  value,
  children,
}: {
  value: CompanySettings | null;
  children: ReactNode;
}) {
  if (value === null) return children;
  return <ServerCompanySettings value={value}>{children}</ServerCompanySettings>;
}

function ServerCompanySettings({ value, children }: { value: CompanySettings; children: ReactNode }) {
  const [settings, setSettings] = useState(value);
  // A new value from the server (another save, a reload) replaces the local one.
  const [loaded, setLoaded] = useState(value);
  if (loaded !== value) {
    setLoaded(value);
    setSettings(value);
  }
  return <CompanySettingsContext value={[settings, setSettings]}>{children}</CompanySettingsContext>;
}

/** The server's values and their setter, or null in the demo. */
export function useServerCompanySettings(): Saved | null {
  return useContext(CompanySettingsContext);
}
