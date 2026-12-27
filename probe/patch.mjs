// TEMPORARY: changes when the client sheet opens, before the build.
import { readFileSync, writeFileSync } from "node:fs";
const v = process.env.VARIANT;
if (v === "effect" || v === "paint") {
  const p = "src/features/orders/orders-screen.tsx";
  let s = readFileSync(p, "utf8");
  const before = s;
  s = s.replace(
    /const \[sheetOpen, setSheetOpen\] = useState\(\s*\(\) =>[\s\S]*?matches,\s*\);/,
    `const [sheetOpen, setSheetOpen] = useState(false);
  const [openLinked] = useState(linkedOrder !== null);
  useEffect(() => {
    if (!openLinked || window.matchMedia("(min-width: 1024px)").matches) return;
    ${
      v === "effect"
        ? "setSheetOpen(true);"
        : `let f = requestAnimationFrame(() => { f = requestAnimationFrame(() => setSheetOpen(true)); });
    return () => cancelAnimationFrame(f);`
    }
  }, [openLinked]);`,
  );
  if (s === before) throw new Error("patch did not apply");
  writeFileSync(p, s);
}
