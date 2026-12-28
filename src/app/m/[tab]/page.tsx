import { notFound } from "next/navigation";
import { AgendaView } from "@/features/installer/agenda-view";
import { ProfileView } from "@/features/installer/profile-view";
import { RouteView } from "@/features/installer/route-view";
import { StockView } from "@/features/installer/stock-view";
import { guardPage } from "@/server/access";

/** URL slugs in PT, as in docs/03_screens.md S-28. */
const views = { agenda: AgendaView, mapa: RouteView, estoque: StockView, perfil: ProfileView } as const;

export function generateStaticParams() {
  return Object.keys(views).map((tab) => ({ tab }));
}

/** Installer tabs: Agenda, Estoque, Perfil (S-28), and the day on the map (MAP-2). */
export default async function InstallerTabPage({ params }: PageProps<"/m/[tab]">) {
  await guardPage({ installerApp: true });
  const { tab } = await params;
  if (!Object.hasOwn(views, tab)) notFound();
  const View = views[tab as keyof typeof views];
  return <View />;
}
