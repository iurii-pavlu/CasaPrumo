import { redirect } from "next/navigation";

/**
 * Settings opens on «ИИ и уведомления», the first tab with a screen (A-26).
 * A-28 points this at «Компания» once that tab is built.
 */
export default function SettingsPage() {
  redirect("/settings/ai");
}
