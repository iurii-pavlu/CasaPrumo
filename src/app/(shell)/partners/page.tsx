import { PartnersScreen } from "@/features/partners/partners-screen";
import { repositories } from "@/server/repositories";

/** Partners B2B (S-19): KR strip, partner table, "+ Партнёр". */
export default async function PartnersPage() {
  const data = await (await repositories()).partners.load();
  return <PartnersScreen data={data} />;
}
