import { JobsDataProvider } from "@/features/jobs/jobs-context";
import { JobsScreen } from "@/features/jobs/jobs-screen";
import { repositories } from "@/server/repositories";
import { guardPage } from "@/server/access";

/** Jobs (S-11): installer schedule by week and day. */
export default async function JobsPage() {
  await guardPage({ module: "jobs" });
  const data = await (await repositories()).jobs.load();
  return (
    <JobsDataProvider data={data}>
      <JobsScreen />
    </JobsDataProvider>
  );
}
