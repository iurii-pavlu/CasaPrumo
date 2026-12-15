import { notFound } from "next/navigation";
import { PersonCard } from "@/features/team/person-card";
import { guardPage } from "@/server/access";
import { repositories } from "@/server/repositories";
import { demoRepositories } from "@/server/repositories/demo";

/** The demo team is prerendered; with the database other ids render on request. */
export async function generateStaticParams() {
  const { members } = await demoRepositories.team.load();
  return members.map((m) => ({ id: m.personId }));
}

/** Person card (S-15). */
export default async function PersonPage({ params }: PageProps<"/team/[id]">) {
  await guardPage({ module: "team" });
  const { id } = await params;
  const data = await (await repositories()).team.load();
  if (!data.members.some((m) => m.personId === id)) notFound();
  return <PersonCard id={id} data={data} />;
}
