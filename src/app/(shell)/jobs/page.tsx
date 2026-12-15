import { JobsDataProvider } from "@/features/jobs/jobs-context";
import { JobsScreen } from "@/features/jobs/jobs-screen";
import { repositories } from "@/server/repositories";

/** Jobs (S-11): installer schedule by week and day. */
export default async function JobsPage() {
  const data = await (await repositories()).jobs.load();
  return (
    <JobsDataProvider data={data}>
      <JobsScreen />
    </JobsDataProvider>
  );
}
