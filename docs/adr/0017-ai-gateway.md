# ADR 0017 — One gateway to the chat models

Status: accepted (H-02, 28/12/2026); the choice of the model waits for the comparison (H-06) and the owner's keys

## Context

The owner wants a chat that answers questions about all figures of the panel (28/12/2026) and thinks of Kimi K3.1 Pro; Claude Sonnet 5.6 costs the same. He should be able to change the model without new code, and a paid model must never cost more than he allowed. ADR 0016 already talks to AI providers over plain HTTPS, without their SDKs.

## Decision

1. **Three API types behind one interface** (`src/server/ai-gateway/`): `openai_chat` (Kimi, DeepSeek), `openai_responses`, `anthropic_messages`. The rest of the panel knows messages, tools and token counts only. A new model of a known provider is a row; a new provider of a known type is a line in `chatProviders`.
2. **The address is never typed in.** It follows from the type, and for `openai_chat` from a fixed list of providers. A free «base URL» (as in the Phase A mockup and BACKEND §16.1) would let one wrong field send a key and the company's figures to a stranger, or make our server call addresses inside its own network. OpenRouter and local models are left out until the owner asks for them.
3. **The cap is per connection and São Paulo day, and is checked before the call.** The highest price a request can have is added to the day's sum under a lock on the connection; a request that would pass the cap is not sent; the real price takes its place after. The bound on the input is the request's size in bytes, because a token is never less than a byte. That is several times more than Russian or Portuguese text really takes, so a cap stops a little early near its end; it cannot be passed by a long table or an unusual language.
4. **Money is US dollars** (millionths), as the providers bill it. The panel has no exchange rate and does not invent one; the settings screen (H-03) says so.
5. **The fallback** answers when the main model fails or has reached its cap. When a model declines or runs out of room, no other one is asked: that is an answer, and asking around for a more pleasing one costs twice.
6. **A model's turn goes back to it unchanged,** thinking included, because every provider wants that while tools are used. Another model gets only the text and the tool calls.
7. **The gateway runs no tool.** It hands over what the model wrote; the chat (H-04) checks the input and runs the tool with the rights of the person who asked.
8. **The stand-in answers on a PC and in CI only** (`APP_BASE_URL` on localhost), and says that it is one. On the server a missing model is an error: an invented answer there would be taken for a real figure.

## Consequences

- Nothing is paid until the owner enters a key; every test runs on recorded answers.
- What the documentation leaves open is listed in BACKEND §16.1 and checked with the first real key.
- Answers come whole, not word by word. Streaming can come with the chat screens (H-05) if waiting proves too long.
- The Telegram message at a reached cap comes with the settings (H-03), where its rule is switched on.
