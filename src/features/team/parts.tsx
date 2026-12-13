"use client";

import { useTranslations } from "next-intl";
import { StatusChip } from "@/components/blocks/status-chip";
import type { MemberStatus } from "@/demo/team";

/** Initials in a round tile: the photo placeholder of the prototype. */
export function Avatar({ name, size = "md" }: { name: string; size?: "md" | "lg" }) {
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={
        size === "lg"
          ? "flex size-14 shrink-0 items-center justify-center rounded-full bg-[#EFE7FA] text-lg font-bold text-[#8152C2]"
          : "flex size-10 shrink-0 items-center justify-center rounded-full bg-[#EFE7FA] text-sm font-bold text-[#8152C2]"
      }
    >
      {initials}
    </span>
  );
}

export function MemberStatusChip({ status }: { status: MemberStatus }) {
  const t = useTranslations("team.status");
  return <StatusChip tone={status === "active" ? "green" : "neutral"}>{t(status)}</StatusChip>;
}
