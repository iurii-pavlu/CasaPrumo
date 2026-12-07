/**
 * Work-only assistant (S-27): a typed question is matched to one of the
 * three demo topics by keywords in RU and PT; anything else gets the fixed
 * refusal. Phase E replaces this with the agent and its tool whitelist.
 */
export type AssistantTopic = "tomorrow" | "materials" | "target" | "offTopic";

const keywords: Record<Exclude<AssistantTopic, "offTopic">, RegExp> = {
  tomorrow: /завтр|график|расписан|amanh[ãa]|agenda/i,
  materials: /материал|дюбел|саморез|material|bucha|parafuso/i,
  target: /цел[ьи]|план|осталось|meta|falta/i,
};

export function topicFor(question: string): AssistantTopic {
  for (const [topic, re] of Object.entries(keywords) as [AssistantTopic, RegExp][]) {
    if (re.test(question)) return topic;
  }
  return "offTopic";
}

/** Stock item is low when it has a threshold and is at or below it. */
export function isLow(item: { qty: number; lowAt?: number }): boolean {
  return item.lowAt !== undefined && item.qty <= item.lowAt;
}
