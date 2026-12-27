"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { formatDate, localDateOf } from "@/lib/dates";
import { formatMoney } from "@/lib/format";
import {
  csvCampaigns,
  csvFields,
  decodeCsv,
  detectColumns,
  entriesOf,
  MAX_CSV_BYTES,
  parseCsvTable,
  readCsvSpend,
  requiredCsvFields,
  suggestCampaign,
  type CsvColumns,
  type CsvTable,
} from "./ad-csv";
import {
  csvChannels,
  isSpendEntry,
  MAX_IMPORT_DAYS,
  planImport,
  type CsvChannel,
  type ImportPlan,
  type SpendDay,
} from "./ad-spend";
import { sortCampaigns } from "./campaign-logic";
import type { Campaigns } from "./use-campaigns";

const field = "min-h-11 w-full rounded-md border border-input bg-card px-2 text-[13px] md:min-h-9";
/** Rows of a list on the sheet; the rest is counted. */
const SHOWN = 8;

interface Props {
  campaigns: Campaigns;
  onClose: () => void;
}

type FileProblem = "tooBig" | "excel" | "notCsv" | "unreadable";

/**
 * «Загрузить CSV» (C-04): the export of Meta Ads Manager or Google Ads by day.
 * The file is read in the browser; its columns and campaigns are matched, the
 * check shows what is new and what changes, and only then the days are saved.
 */
export function ImportSpendSheet({ campaigns, onClose }: Props) {
  const t = useTranslations("marketing.campaigns");
  const [channel, setChannel] = useState<CsvChannel>("meta");
  const [table, setTable] = useState<CsvTable | null>(null);
  const [fileProblem, setFileProblem] = useState<FileProblem | null>(null);
  const [columns, setColumns] = useState<CsvColumns | null>(null);
  /** The person's own choice of a campaign for a name of the file; "" leaves it out. */
  const [chosen, setChosen] = useState<ReadonlyMap<string, string>>(new Map());
  const [check, setCheck] = useState<{ saved: SpendDay[]; plan: ImportPlan } | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);

  const own = sortCampaigns(campaigns.rows).filter((c) => c.channel === channel);
  const codeOf = (id: string) => campaigns.rows.find((c) => c.id === id)?.code ?? "";

  /** Any change of the file, its columns or its campaigns needs a new check. */
  const reset = () => {
    setCheck(null);
    setStale(false);
  };
  const show = (next: CsvTable | null, from: CsvChannel) => {
    setTable(next);
    setColumns(next && detectColumns(next.headers, campaigns.csvColumns[from] ?? null));
    setChosen(new Map());
    reset();
  };

  const read = async (file: File | undefined) => {
    show(null, channel);
    setFileProblem(null);
    if (!file) return;
    if (file.size > MAX_CSV_BYTES) return setFileProblem("tooBig");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // An .xlsx is a zip archive: "PK".
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) return setFileProblem("excel");
      const found = parseCsvTable(decodeCsv(bytes));
      if (!found || found.rows.length === 0) return setFileProblem("notCsv");
      show(found, channel);
    } catch {
      setFileProblem("unreadable");
    }
  };

  const missing = columns ? requiredCsvFields.filter((f) => columns[f] === null) : [];
  const today = localDateOf(new Date());
  const spend = table && columns && missing.length === 0 ? readCsvSpend(table, columns, today) : null;
  const names = spend ? csvCampaigns(spend.lines) : [];
  const assigned = new Map(
    names.map(({ name }) => [
      name,
      chosen.has(name) ? chosen.get(name)! : (suggestCampaign(name, own, channel)?.id ?? ""),
    ]),
  );
  const entries = spend ? entriesOf(spend.lines, assigned) : [];
  const total = entries.reduce((sum, e) => sum + e.spendCents, 0);
  const leftOut = names.filter((n) => !assigned.get(n.name));
  const tooMany = entries.length > MAX_IMPORT_DAYS;
  /** Several lines of one campaign and day may add up to an impossible amount. */
  const impossible = entries.some((e) => !isSpendEntry(e, today));
  const ready =
    spend !== null &&
    spend.problems.length === 0 &&
    spend.currency === null &&
    entries.length > 0 &&
    !tooMany &&
    !impossible;

  const runCheck = async () => {
    setBusy(true);
    const saved = await campaigns.savedDays(entries);
    setBusy(false);
    if (saved) setCheck({ saved, plan: planImport(entries, saved) });
  };
  const save = async () => {
    if (!check || !columns) return;
    setBusy(true);
    const outcome = await campaigns.importSpend(channel, columns, entries, check.saved);
    setBusy(false);
    if (outcome === "saved") onClose();
    else if (outcome === "stale") {
      setCheck(null);
      setStale(true);
    }
  };

  const more = (n: number) => n > SHOWN && <li>{t("import.more", { count: n - SHOWN })}</li>;
  const days = entries.map((e) => e.date).sort();

  return (
    <Drawer
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("import.title")}
      description={t("import.hint")}
    >
      <div className="flex flex-col gap-4 text-[13px]" data-testid="import-spend">
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("import.from")}</span>
          <select
            value={channel}
            onChange={(e) => {
              const next = e.target.value as CsvChannel;
              setChannel(next);
              show(table, next);
            }}
            className={field}
          >
            {csvChannels.map((id) => (
              <option key={id} value={id}>
                {t(`channels.${id}`)}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-muted-foreground">{t(`import.howTo.${channel}`)}</p>
        <label className="flex flex-col gap-1">
          <span className="text-ink-soft">{t("import.file")}</span>
          <input
            type="file"
            accept=".csv,.txt,text/csv"
            onChange={(e) => void read(e.target.files?.[0])}
            className="min-h-11 text-[13px] md:min-h-9"
          />
        </label>
        {fileProblem && (
          <p className="text-destructive" role="alert">
            {t(`import.fileProblems.${fileProblem}`)}
          </p>
        )}

        {table && columns && (
          <details open={missing.length > 0 || undefined} className="rounded-md border border-border p-2.5">
            <summary className="cursor-pointer font-semibold">{t("import.columns")}</summary>
            <div className="mt-2 flex flex-col gap-2">
              {csvFields.map((f) => (
                <label key={f} className="grid grid-cols-2 items-center gap-2">
                  <span>{t(`import.fields.${f}`)}</span>
                  <select
                    value={columns[f] ?? ""}
                    onChange={(e) => {
                      setColumns({ ...columns, [f]: e.target.value || null });
                      reset();
                    }}
                    className={field}
                    aria-label={t(`import.fields.${f}`)}
                    aria-invalid={missing.includes(f)}
                  >
                    <option value="">{t("import.noColumn")}</option>
                    {[...new Set(table.headers)]
                      .filter((h) => h !== "")
                      .map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          </details>
        )}
        {missing.length > 0 && (
          <p className="text-destructive" role="alert">
            {t("import.missingColumns")}
          </p>
        )}

        {spend?.currency && (
          <p className="text-destructive" role="alert">
            {t("import.currency", { currency: spend.currency })}
          </p>
        )}
        {spend && spend.lines.length > 0 && spend.currency === null && !spend.currencyNamed && (
          <p className="rounded-md bg-warning-soft px-2.5 py-2" data-testid="import-no-currency">
            {t("import.noCurrency")}
          </p>
        )}
        {spend && spend.problems.length > 0 && (
          <div className="rounded-md bg-warning-soft px-2.5 py-2" role="alert" data-testid="import-problems">
            <p className="font-semibold">{t("import.problemsTitle", { count: spend.problems.length })}</p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {spend.problems.slice(0, SHOWN).map((p, i) => (
                <li key={i}>
                  {t("import.line", { line: p.line })} {t(`import.problems.${p.kind}`, { text: p.text })}
                </li>
              ))}
              {more(spend.problems.length)}
            </ul>
          </div>
        )}

        {spend && names.length > 0 && (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-bold">{t("import.campaigns")}</h3>
            <p className="text-xs text-muted-foreground">{t("import.campaignsHint")}</p>
            {names.map((n) => (
              <label key={n.name} className="flex flex-col gap-1">
                <span className="break-words">
                  {n.name}{" "}
                  <span className="text-muted-foreground">
                    {t("import.daysAndSum", { days: n.days, amount: formatMoney(n.spendCents) })}
                  </span>
                </span>
                <select
                  value={assigned.get(n.name)}
                  onChange={(e) => {
                    setChosen(new Map(chosen).set(n.name, e.target.value));
                    reset();
                  }}
                  className={field}
                  aria-label={t("import.campaignFor", { name: n.name })}
                >
                  <option value="">{t("import.skip")}</option>
                  {own.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </section>
        )}

        {spend && (
          <div className="flex flex-col gap-1" data-testid="import-summary">
            {entries.length > 0 && (
              <p className="font-semibold">
                {t("import.summary", {
                  days: entries.length,
                  from: formatDate(days[0]!),
                  to: formatDate(days.at(-1)!),
                  amount: formatMoney(total),
                })}
              </p>
            )}
            {leftOut.length > 0 && (
              <p className="text-warning">
                {t("import.leftOut", {
                  count: leftOut.length,
                  amount: formatMoney(leftOut.reduce((sum, n) => sum + n.spendCents, 0)),
                })}
              </p>
            )}
            {spend.totals > 0 && (
              <p className="text-xs text-muted-foreground">{t("import.totals", { count: spend.totals })}</p>
            )}
            {tooMany && (
              <p className="text-destructive" role="alert">
                {t("import.tooMany", { max: MAX_IMPORT_DAYS })}
              </p>
            )}
            {impossible && !tooMany && (
              <p className="text-destructive" role="alert">
                {t("import.impossible")}
              </p>
            )}
          </div>
        )}

        {stale && (
          <p className="rounded-md bg-warning-soft px-2.5 py-2" role="alert">
            {t("import.stale")}
          </p>
        )}
        {check && (
          <div className="rounded-md bg-surface px-2.5 py-2" data-testid="import-plan">
            <p>
              {t("import.plan", {
                added: check.plan.added.length,
                changed: check.plan.changed.length,
                same: check.plan.unchanged,
              })}
            </p>
            {check.plan.changed.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5">
                {check.plan.changed.slice(0, SHOWN).map(({ before, after }) => (
                  <li key={`${after.campaignId} ${after.date}`}>
                    {codeOf(after.campaignId)} · {formatDate(after.date)}: {formatMoney(before.spendCents)} →{" "}
                    {formatMoney(after.spendCents)}
                  </li>
                ))}
                {more(check.plan.changed.length)}
              </ul>
            )}
          </div>
        )}
        {table &&
          (check ? (
            <Button
              type="button"
              size="touch"
              disabled={busy || check.plan.added.length + check.plan.changed.length === 0}
              onClick={() => void save()}
            >
              {t("import.save")}
            </Button>
          ) : (
            <Button type="button" size="touch" disabled={busy || !ready} onClick={() => void runCheck()}>
              {t("import.check")}
            </Button>
          ))}
      </div>
    </Drawer>
  );
}
