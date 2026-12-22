#!/usr/bin/env node
// The install rehearsal (B-46) runs the runbook's own commands, so an edit to the runbook is what CI
// tests. A step is a top-level numbered item ("12. **…**"); its commands are the fenced blocks
// inside it, up to the next step or the next "## " heading.
//
//   node .github/scripts/runbook.mjs check <english.md> <russian.md>
//       the two languages have the same steps, and in each step the same blocks with the same
//       commands (the words in <angle brackets> are translated, so they are compared as "<>")
//   node .github/scripts/runbook.mjs block <runbook.md> <step> [<n>] [<language>]
//       prints the n-th (from 1, default 1) block of that language (default bash) of the step
import { readFileSync } from "node:fs";

function parse(file) {
  const steps = new Map();
  let step = null;
  let fence = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (fence) {
      if (line.trim() === "```") {
        steps.get(step).push({ lang: fence.lang, code: fence.lines.join("\n") + "\n" });
        fence = null;
      } else fence.lines.push(line.slice(Math.min(fence.indent, line.length - line.trimStart().length)));
      continue;
    }
    const head = /^(\d+)\. /.exec(line);
    if (head) {
      step = Number(head[1]);
      if (steps.has(step)) throw new Error(`${file}: step ${step} appears twice`);
      steps.set(step, []);
      continue;
    }
    if (line.startsWith("## ")) {
      step = null;
      continue;
    }
    const open = /^(\s*)```(\S*)\s*$/.exec(line);
    if (open && step !== null) fence = { indent: open[1].length, lang: open[2] || "text", lines: [] };
  }
  if (fence) throw new Error(`${file}: a code block in step ${step} is not closed`);
  return steps;
}

const [command, ...args] = process.argv.slice(2);
if (command === "check") {
  const [en, ru] = args.map(parse);
  const problems = [];
  const numbers = [...en.keys()];
  numbers.forEach((n, i) => {
    if (n !== i + 1) problems.push(`English: step ${n} where ${i + 1} was expected`);
  });
  if ([...ru.keys()].join() !== numbers.join())
    problems.push("the two languages number their steps differently");
  const plain = (code) => code.replace(/<[^>\n]+>/g, "<>");
  for (const n of numbers) {
    const a = en.get(n);
    const b = ru.get(n) ?? [];
    if (a.map((x) => x.lang).join() !== b.map((x) => x.lang).join())
      problems.push(
        `step ${n}: blocks ${a.map((x) => x.lang).join(",") || "none"} in English, ${b.map((x) => x.lang).join(",") || "none"} in Russian`,
      );
    else
      a.forEach(
        (x, i) =>
          plain(x.code) !== plain(b[i].code) &&
          problems.push(`step ${n}: block ${i + 1} (${x.lang}) differs`),
      );
  }
  if (problems.length > 0) {
    console.error(`${args[0]} and ${args[1]} differ:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`${numbers.length} steps, the same commands in both languages.`);
} else if (command === "block") {
  const [file, step, n = "1", lang = "bash"] = args;
  const blocks = (parse(file).get(Number(step)) ?? []).filter((b) => b.lang === lang);
  const block = blocks[Number(n) - 1];
  if (!block) {
    console.error(`${file}: step ${step} has no ${lang} block number ${n} (it has ${blocks.length})`);
    process.exit(1);
  }
  process.stdout.write(block.code);
} else {
  console.error(
    "Usage: runbook.mjs check <english.md> <russian.md> | block <runbook.md> <step> [<n>] [<language>]",
  );
  process.exit(1);
}
