import { PortfolioScreen } from "@/features/portfolio/portfolio-screen";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";

/** Marketing → «Портфолио» (S-16, C-03): after-photos of works whose client agreed. */
export default async function PortfolioPage() {
  await guardPage({ module: "marketing" });
  const data = await (await repositories()).portfolio.load();
  return <PortfolioScreen data={data} />;
}
