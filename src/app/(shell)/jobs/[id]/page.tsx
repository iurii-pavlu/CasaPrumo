import { notFound } from "next/navigation";
import { scheduledJobs } from "@/demo/jobs";
import { JobDetail } from "@/features/jobs/job-detail";

export function generateStaticParams() {
  return scheduledJobs.map((j) => ({ id: j.id }));
}

/** Job card for the owner (S-12). */
export default async function JobPage({ params }: PageProps<"/jobs/[id]">) {
  const { id } = await params;
  if (!scheduledJobs.some((j) => j.id === id)) notFound();
  return <JobDetail id={id} />;
}
