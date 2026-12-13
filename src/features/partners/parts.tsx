"use client";

import { useTranslations } from "next-intl";
import { StatusChip, type StatusTone } from "@/components/blocks/status-chip";
import type { PartnerStatus } from "@/demo/partners";

const tone: Record<PartnerStatus, StatusTone> = { active: "green", prospect: "amber", paused: "neutral" };

export function PartnerStatusChip({ status }: { status: PartnerStatus }) {
  const t = useTranslations("partners.statuses");
  return <StatusChip tone={tone[status]}>{t(status)}</StatusChip>;
}
