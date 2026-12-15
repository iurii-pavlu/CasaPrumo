import { redirect } from "next/navigation";
import { guardPage } from "@/server/access";

/** Settings opens on «Компания», the first tab (A-28a). */
export default async function SettingsPage() {
  await guardPage({ module: "settings" });
  redirect("/settings/company");
}
