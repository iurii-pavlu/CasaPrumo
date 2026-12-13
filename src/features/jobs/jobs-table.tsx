"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { DataTable, type Column } from "@/components/blocks/data-table";
import type { ScheduledJob } from "@/demo/jobs";
import { AccessBadge } from "@/features/installer/access-badge";
import { formatDayParts } from "@/lib/dates";
import { cityCode, JobStatusBadge } from "./parts";

/** Plain view (V): the week as one sortable table. */
export function JobsTable({ jobs }: { jobs: readonly ScheduledJob[] }) {
  const t = useTranslations("jobs.columns");
  const locale = useLocale();
  const columns: Column<ScheduledJob>[] = [
    {
      id: "when",
      header: t("when"),
      sortValue: (j) => j.date + j.time,
      cell: (j) => {
        const { weekday, date } = formatDayParts(j.date, locale);
        return (
          <Link href={`/jobs/${j.id}`} className="font-medium text-primary hover:underline">
            {weekday} {date} · {j.time}
          </Link>
        );
      },
    },
    {
      id: "client",
      header: t("client"),
      sortValue: (j) => j.clientFirstName,
      cell: (j) => j.clientFirstName,
    },
    { id: "job", header: t("job"), cell: (j) => `${j.orderNumber} · ${j.title[locale]}` },
    { id: "place", header: t("place"), cell: (j) => `${j.district} · ${cityCode(j.cityId)}` },
    { id: "access", header: t("access"), cell: (j) => <AccessBadge status={j.accessStatus} /> },
    {
      id: "status",
      header: t("status"),
      sortValue: (j) => j.status,
      cell: (j) => <JobStatusBadge status={j.status} />,
    },
  ];
  return (
    <div className="overflow-x-auto" data-testid="jobs-table">
      <DataTable
        columns={columns}
        rows={jobs}
        rowKey={(j) => j.id}
        initialSort={{ columnId: "when", dir: "asc" }}
      />
    </div>
  );
}
