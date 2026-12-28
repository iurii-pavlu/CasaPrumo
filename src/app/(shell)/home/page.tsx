import { company, people } from "@/demo/company";
import { HomeScreen } from "@/features/home/home-screen";
import { demoPersonOf } from "@/features/home/summary";
import { canAccess } from "@/lib/permissions";
import { allows, guardPage, requestAccess } from "@/server/access";
import { loadHome } from "@/server/home/load";
import { repositories } from "@/server/repositories";
import { localDate, localInstant } from "@/server/repositories/db/shared";

/** Home (S-00, H-01): the short summary the owner and the manager land on. */
export default async function HomePage() {
  const viewer = await guardPage({ home: true });
  const repos = await repositories();
  const access = await requestAccess();
  if (!viewer || access.mode !== "real") {
    // The demo picks the role in the browser, so both summaries of the invented data go with the page.
    const demo = (role: "owner" | "manager") =>
      loadHome(repos, (module) => canAccess(role, module), {
        id: demoPersonOf(people, role),
        today: company.today,
        now: company.now,
      });
    return <HomeScreen byRole={{ owner: await demo("owner"), manager: await demo("manager") }} />;
  }
  const now = repos.source === "db" ? new Date() : new Date(company.now);
  const summary = await loadHome(repos, (module) => allows(access.matrix, viewer.role, module, "view"), {
    id: viewer.personId,
    today: localDate(now),
    now: localInstant(now),
  });
  return <HomeScreen byRole={{ [viewer.role]: summary }} />;
}
