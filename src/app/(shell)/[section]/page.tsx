import { notFound } from "next/navigation";
import { SectionPlaceholder } from "@/components/shell/section-placeholder";
import { isSectionId, sectionIds } from "@/config/sections";

export function generateStaticParams() {
  return sectionIds.map((section) => ({ section }));
}

export default async function SectionPage({ params }: PageProps<"/[section]">) {
  const { section } = await params;
  if (!isSectionId(section)) notFound();
  return <SectionPlaceholder section={section} />;
}
