import { demoAiVisibility, demoAutoCheckSettings } from "@/demo/ai-visibility";
import { AutoCheckCard } from "@/features/ai-visibility/auto-check-card";
import { PromptsCard } from "@/features/ai-visibility/prompts-card";
import { guardPage } from "@/server/access";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { loadAutoCheckSettings } from "@/server/ai-visibility/auto-settings";
import { loadPrompts } from "@/server/ai-visibility/prompts";
import { appDb, dataSource } from "@/server/repositories";

/** Settings → «Маркетинг» (C-21, C-25): the questions asked to AI assistants and the weekly check. */
export default async function SettingsMarketingPage() {
  const viewer = await guardPage({ module: "settings" });
  if (dataSource() !== "db" || !viewer)
    return (
      <div className="flex flex-col gap-4">
        <PromptsCard prompts={demoAiVisibility.prompts} onServer={false} />
        <AutoCheckCard settings={demoAutoCheckSettings} onServer={false} />
      </div>
    );
  const { prompts, autoCheck } = await withRowScope(await appDb(), rowScopeOf(viewer), async (tx) => ({
    prompts: await loadPrompts(tx),
    autoCheck: await loadAutoCheckSettings(tx),
  }));
  return (
    <div className="flex flex-col gap-4">
      <PromptsCard prompts={prompts} onServer />
      <AutoCheckCard settings={autoCheck} onServer />
    </div>
  );
}
