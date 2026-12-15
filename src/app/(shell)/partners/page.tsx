import { PartnersScreen } from "@/features/partners/partners-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Partners B2B (S-19): KR strip, partner table, "+ Партнёр". */
export default async function PartnersPage() {
  await guardPage({ module: "partners" });
  const data = await (await repositories()).partners.load();
  return <PartnersScreen data={data} />;
}
