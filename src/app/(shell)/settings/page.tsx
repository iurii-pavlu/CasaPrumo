import { redirect } from "next/navigation";

/** Settings opens on «Компания», the first tab (A-28a). */
export default function SettingsPage() {
  redirect("/settings/company");
}
