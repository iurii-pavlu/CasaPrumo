import { notFound } from "next/navigation";
import { InstallerTabSoon } from "@/features/installer/tab-soon";

/** URL slug (PT, as in docs/03_screens.md S-28) → message key. */
const tabs = { agenda: "agenda", estoque: "stock", perfil: "profile" } as const;
type Tab = keyof typeof tabs;

function isTab(tab: string): tab is Tab {
  return Object.hasOwn(tabs, tab);
}

export function generateStaticParams() {
  return Object.keys(tabs).map((tab) => ({ tab }));
}

/** Agenda, Estoque and Perfil arrive in A-14; until then a placeholder. */
export default async function InstallerTabPage({ params }: PageProps<"/m/[tab]">) {
  const { tab } = await params;
  if (!isTab(tab)) notFound();
  return <InstallerTabSoon tab={tabs[tab]} />;
}
