import { notFound } from "next/navigation";
import { JobsDataProvider } from "@/features/jobs/jobs-context";
import { JobDetail } from "@/features/jobs/job-detail";
import { repositories } from "@/server/repositories";
import { demoRepositories } from "@/server/repositories/demo";
import { guardPage } from "@/server/access";

/** The demo jobs are prerendered; with the database other ids render on request. */
export async function generateStaticParams() {
  const { jobs } = await demoRepositories.jobs.load();
  return jobs.map((j) => ({ id: j.id }));
}

/** Job card for the owner (S-12). */
export default async function JobPage({ params }: PageProps<"/jobs/[id]">) {
  await guardPage({ module: "jobs" });
  const { id } = await params;
  const data = await (await repositories()).jobs.load();
  if (!data.jobs.some((j) => j.id === id)) notFound();
  return (
    <JobsDataProvider data={data}>
      <JobDetail id={id} />
    </JobsDataProvider>
  );
}
