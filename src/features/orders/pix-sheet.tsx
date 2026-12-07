"use client";

import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Drawer } from "@/components/blocks/drawer";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import type { BoardOrder } from "./logic";

/** Not a real QR code: a fixed pattern so nobody can pay a demo charge. */
function FakeQr() {
  const size = 21;
  const finderAt = (x: number, y: number): [number, number] | null => {
    for (const [ox, oy] of [
      [0, 0],
      [size - 7, 0],
      [0, size - 7],
    ])
      if (x >= ox && x < ox + 7 && y >= oy && y < oy + 7) return [x - ox, y - oy];
    return null;
  };
  const cells: { x: number; y: number }[] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const f = finderAt(x, y);
      const on = f
        ? f[0] === 0 ||
          f[0] === 6 ||
          f[1] === 0 ||
          f[1] === 6 ||
          (f[0] >= 2 && f[0] <= 4 && f[1] >= 2 && f[1] <= 4)
        : (x * 7 + y * 13 + x * y) % 5 < 2;
      if (on) cells.push({ x, y });
    }
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="size-48 self-center" role="img" aria-hidden="true">
      <rect width={size} height={size} fill="#fff" />
      {cells.map((c) => (
        <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width={1} height={1} fill="#24302C" />
      ))}
    </svg>
  );
}

const DEMO_CODE = "00020126DEMO.CASAPRUMO.PIX.NAO.PAGAR5204000053039865802BR6304DEMO";

/** "Pix-счёт": demo charge with a fake QR and copy-paste code (Phase A, nothing is sent). */
export function PixSheet({ order, onClose }: { order: BoardOrder | null; onClose: () => void }) {
  const t = useTranslations("orders");
  return (
    <Drawer
      open={order !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t("pix.title", { number: order?.number ?? "" })}
      description={t("pix.description")}
    >
      {order?.amountCents != null && (
        <>
          <p className="text-2xl font-bold tabular-nums">{formatMoney(order.amountCents)}</p>
          <FakeQr />
          <label className="flex flex-col gap-1 text-[13px]">
            <span className="text-ink-soft">{t("pix.code")}</span>
            <input
              readOnly
              value={DEMO_CODE}
              className="min-h-11 rounded-md border border-input bg-surface px-2 font-mono text-xs"
            />
          </label>
          <Button
            className="min-h-11"
            onClick={() => {
              void navigator.clipboard?.writeText(DEMO_CODE).catch(() => undefined);
              toast(t("pix.copied"));
            }}
          >
            {t("pix.copy")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("pix.demoNote")}</p>
        </>
      )}
    </Drawer>
  );
}
