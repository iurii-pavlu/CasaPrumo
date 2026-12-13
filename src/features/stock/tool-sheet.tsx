"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { company, people } from "@/demo/company";
import type { ToolRecord } from "@/demo/stock";
import { formatDate } from "@/lib/dates";
import { isOut } from "./logic";

const installers = people.filter((p) => p.role === "installer");

interface Props {
  tool: ToolRecord | null;
  onClose: () => void;
  onIssue: (toolId: string, personId: string) => void;
  onReturn: (toolId: string) => void;
}

/** «Выдать» / «Вернуть» sheet for one tool (S-13). Which one depends on where the tool is. */
export function ToolSheet({ tool, onClose, onIssue, onReturn }: Props) {
  const t = useTranslations("stock");
  const locale = useLocale();
  const [personId, setPersonId] = useState(installers[0]?.id ?? "");
  const out = tool !== null && isOut(tool);
  const name = tool?.name[locale] ?? "";
  const holder = people.find((p) => p.id === tool?.issuedTo)?.displayName[locale] ?? "";

  return (
    <Drawer
      open={tool !== null}
      onOpenChange={(open) => !open && onClose()}
      title={out ? t("returnSheet.title", { tool: name }) : t("issueSheet.title", { tool: name })}
      description={
        out
          ? t("returnSheet.body", {
              serial: tool?.serial ?? "",
              name: holder,
              date: formatDate(tool?.issuedAt ?? ""),
            })
          : t("issueSheet.body", { serial: tool?.serial ?? "" })
      }
    >
      {tool && !out && (
        <fieldset className="flex flex-col gap-1" data-testid="issue-to">
          <legend className="mb-1 text-[13px] text-ink-soft">{t("issueSheet.who")}</legend>
          {installers.map((p) => (
            <label key={p.id} className="flex min-h-11 items-center gap-2.5 rounded-md px-2 hover:bg-surface">
              <input
                type="radio"
                name="issue-to"
                value={p.id}
                checked={personId === p.id}
                onChange={() => setPersonId(p.id)}
                className="size-4 accent-primary"
              />
              {p.displayName[locale]}
            </label>
          ))}
        </fieldset>
      )}
      {tool && (
        <p className="text-sm text-ink-soft">
          {out
            ? t("returnSheet.date", { date: formatDate(company.today) })
            : t("issueSheet.date", { date: formatDate(company.today) })}
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          className="min-h-11"
          disabled={!tool || (!out && !personId)}
          onClick={() => {
            if (!tool) return;
            if (out) onReturn(tool.id);
            else onIssue(tool.id, personId);
          }}
        >
          {out ? t("returnSheet.confirm") : t("issueSheet.confirm")}
        </Button>
        <Button variant="outline" className="min-h-11" onClick={onClose}>
          {t("cancel")}
        </Button>
      </div>
    </Drawer>
  );
}
