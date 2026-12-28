# ADR 0016 — The weekly check of AI assistants

Status: accepted for the mock part · 28/12/2026 · task C-25

## Context

BACKEND §22.1 asks four assistants the owner's 14 questions every Monday through their APIs: OpenAI's Responses API, Gemini with Google Search grounding, Perplexity's Sonar API and Claude's Messages API, with a hard cap of US$ 3 per run, and has "the cheap model" extract the competitors. It also says to verify each provider's current parameters before building. The documentation read on 28/12/2026 differs in two places, and the cap needed a decision on what "hard" means. The owner decided that paid keys wait until the Google Business Profile and the first reviews exist (docs/plans/phase-c.md §7.5), so everything is built and tested on recorded answers.

## Decisions

1. **Gemini is not asked by the program.** The Gemini API's terms for "Grounding with Google Search" (updated 28/04/2026) allow showing a searched answer only "to the end user who submitted the prompt", and forbid to "analyze" such answers or to have them "accessed or collected by automated or programmatic means". A weekly check does exactly that. Without search, Gemini would answer from memory, which measures nothing local. So Gemini stays in the phone check of C-21, the screen says why, and the database refuses an automatic Gemini answer and a Gemini connection for the check. If Google gives permission or changes its terms, the adapter is one more class and one migration.
2. **Perplexity through its Agent API.** Perplexity ended the Sonar chat API on 27/09/2026. `POST https://api.perplexity.ai/v1/agent` with the model `perplexity/sonar` and the tool `web_search` takes its place.
3. **Models near what a client uses, at a price that fits.** `chat-latest` is the model ChatGPT itself uses; `perplexity/sonar`; `claude-sonnet-5-6`, because with Claude Opus the 42 questions of a week would not fit US$ 3. Model and prices are columns of `ai_connections`, so a change needs no release.
4. **Plain HTTPS, no provider SDK.** Each adapter sends one request shape through one small transport (`src/server/ai-engines/transport.ts`): https only, no redirects, a time and a size limit. Three SDKs for that would be three dependencies. The address is fixed by the connection's type, so a key can only go to its own provider.
5. **The cap is reserved before the call.** The highest expected price of a call is added to the week's cost by one SQL statement that refuses to pass the cap; after the answer the real price replaces it. A crash between the two leaves the higher sum. The budget is the week's, so a retry gets no new money. No provider states the largest number of tokens its search can read, so for ChatGPT and Claude the expected input (60,000 tokens) is a guess: the request limits searches (2) and the answer's length, a call that still costs more than expected stops the run at once, and from then on that price is what is expected. So the cap can be passed by one call's excess at most, once. A spending limit in each provider's own console is the second line, and the owner is asked to set one when the keys come.
6. **Fixed rules read the answers, not a second model.** `mentioned`, `position` and the competitors come from the answer's text and list by rules (`read-answer.ts`). A second model would add a paid call to each answer and would read text written by strangers. The cost: a list written in an unusual way may lose a company or take a heading for one. The first real answers are to be compared by eye; if the rules are too weak, the cheap model of phase E can take over behind the same function.
7. **Automatic and phone answers never mix.** An automatic answer has `week_start`, a phone one has `checked_by`, never both (a database check). The phone card keeps counting phone answers only.
8. **The alert rules are plain functions** over the weeks' figures (`weekly-rules.ts`), queued as the event `aiVisibility`. When C-17 brings `metric_alert_rules`, they become three of its rules.

## Consequences

- Until a key is saved the job does nothing and says so in the log; there are no stand-in figures.
- When the check goes live: save the keys (C-25b), set spending limits at the providers, run it once, compare a few answers by eye and go through the list "Unverified" in BACKEND §22.2b.
- OpenAI asks to show the cited pages as clickable links wherever its searched answers are shown, and Anthropic to show the sources; the addresses are kept in `cited_urls` for that (C-25b).
