import { TodayView } from "@/features/installer/today-view";
import { guardPage } from "@/server/access";

/** Installer "Hoje": today's route and the current job flow (A-12). */
export default async function InstallerTodayPage() {
  await guardPage({ installerApp: true });
  return <TodayView />;
}
