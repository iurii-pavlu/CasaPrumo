import { PartnersScreen } from "@/features/partners/partners-screen";
import { guardPage } from "@/server/access";

/** Partners B2B (S-19): KR strip, partner table, "+ Партнёр". */
export default async function PartnersPage() {
  await guardPage({ module: "partners" });
  return <PartnersScreen />;
}
