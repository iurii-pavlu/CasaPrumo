import { notFound } from "next/navigation";
import { PersonCard } from "@/features/team/person-card";
import { teamIds } from "@/features/team/logic";
import { guardPage } from "@/server/access";

export function generateStaticParams() {
  return teamIds.map((id) => ({ id }));
}

/** Person card (S-15). */
export default async function PersonPage({ params }: PageProps<"/team/[id]">) {
  await guardPage({ module: "team" });
  const { id } = await params;
  if (!teamIds.includes(id)) notFound();
  return <PersonCard id={id} />;
}
