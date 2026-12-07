import { maskPhone, maskSecret } from "./logic";

/** Phone or secret shown masked; the real value never reaches the DOM. */
export function MaskedValue({ kind, value }: { kind: "phone" | "secret"; value: string }) {
  return (
    <span className="font-mono text-[13px] tabular-nums" data-slot="masked-value">
      {kind === "phone" ? maskPhone(value) : maskSecret(value)}
    </span>
  );
}
