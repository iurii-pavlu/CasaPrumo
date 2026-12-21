# Telegram bot: setup and check (B-31)

For the owner on Windows 11, PowerShell in the project folder. Russian version (the one to follow): `RUNBOOK_TELEGRAM.ru.md`.

The bot is closed (whitelist): it talks only to chats the owner linked, and only the owner makes link codes. Any other chat gets one neutral refusal a day and a journal entry (no text, no chat id). Details: docs/BACKEND.md §16.2 «Implementation (B-31a)».

1. **Token:** @BotFather → `/newbot` (or `/token`), put it in `.env` as `TELEGRAM_BOT_TOKEN=…` (no quotes). `.env` is git-ignored; if the token leaks, `/revoke` it in @BotFather.
2. **Check** (database up and migrated, the person has signed in once):
   `npm run telegram:check -- --link <e-mail>` prints PASS / FAIL / SKIP for: token in `.env` (`••••last4` only), which token the panel uses (Settings wins over `.env`), `getMe`, no webhook, database, linked chat (prints a one-time `t.me` link valid 15 minutes and waits up to 3 minutes, `--wait <s>` for longer, until Start is pressed), test message to every linked chat. Exit code 1 on any FAIL. Later runs: `npm run telegram:check`; `-- --samples` also sends one invented sample of every notification the panel sends (marked «[Образец]») to the owner's linked chats only, never to an employee or the team group.
3. **Daily use:** `npm run worker` reads the bot by long polling (no public address needed) and sends the notifications. One token, one running worker: a second one logs `another program reads this bot`.
4. Vercel runs no worker, so Telegram is tested on the PC, then on the server with the same command.
