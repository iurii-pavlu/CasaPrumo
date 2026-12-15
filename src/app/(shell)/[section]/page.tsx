import { notFound } from "next/navigation";
import { SectionPlaceholder } from "@/components/shell/section-placeholder";
import { isSectionId, sectionIds } from "@/config/sections";
import { guardPage } from "@/server/access";

export function generateStaticParams() {
  return sectionIds.map((section) => ({ section }));
}

export default async function SectionPage({ params }: PageProps<"/[section]">) {
  const { section } = await params;
  if (!isSectionId(section)) notFound();
  await guardPage({ module: section });
  return <SectionPlaceholder section={section} />;
}
