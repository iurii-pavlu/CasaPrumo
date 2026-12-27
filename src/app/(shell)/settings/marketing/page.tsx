import { demoAiVisibility } from "@/demo/ai-visibility";
import { PromptsCard } from "@/features/ai-visibility/prompts-card";
import { guardPage } from "@/server/access";
import { rowScopeOf, withRowScope } from "@/server/access/rows";
import { loadPrompts } from "@/server/ai-visibility/prompts";
import { appDb, dataSource } from "@/server/repositories";

/** Settings → «Маркетинг» (C-21): the questions asked to AI assistants. */
export default async function SettingsMarketingPage() {
  const viewer = await guardPage({ module: "settings" });
  if (dataSource() !== "db" || !viewer)
    return <PromptsCard prompts={demoAiVisibility.prompts} onServer={false} />;
  const prompts = await withRowScope(await appDb(), rowScopeOf(viewer), loadPrompts);
  return <PromptsCard prompts={prompts} onServer />;
}
