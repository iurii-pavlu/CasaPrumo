# Two-factor sign-in: lost phone and lost codes

Russian version: `RUNBOOK_2FA.ru.md`. Every person signs in with a password and a 6-digit code from Google Authenticator (B-09, `docs/adr/0012-two-factor.md`).

## A person lost their phone, but has the backup codes

1. On the code screen choose «Нет телефона? Ввести резервный код» and type one of the 10 backup codes. Each code works once.
2. Once signed in, ask the owner to reset the person's 2FA (below) so the new phone is set up at the next sign-in. The remaining backup codes stop working then; new ones are shown.

## A staff member lost the phone and the codes

The owner resets that person's 2FA in Settings → «Пользователи и права»: «Сбросить 2FA» on the person's row, then confirm (B-12b). The button is not on an owner's row; for an owner use the server console, below. The person is signed out on every device; at the next sign-in, with the same password, the panel shows how to set up Google Authenticator again and gives 10 new backup codes. The reset is in the activity journal (`two_factor_reset`).

## The owner lost the phone and the backup codes

Nobody can reset the owner from the panel, on purpose. On the server:

1. Connect to the server (`ssh`, as in the install runbook `RUNBOOK_INSTALL.md`) and go to the panel's folder (`cd ~/casa-prumo`). On your PC instead: open PowerShell in the project folder.
2. Run on the server: `sh deploy/panel.sh reset-2fa your@e-mail` (on the PC: `npm run auth:reset-2fa -- your@e-mail`).
3. It prints `2FA cleared for <name>; signed out on N device(s).` Sign in with your password and set up the app on the new phone. Save the new backup codes in your password manager.

If the password is lost too: first `sh deploy/panel.sh set-password your@e-mail` (on the PC: `npm run auth:set-password -- your@e-mail`), then the steps above.

## The master key (`SECRETS_MASTER_KEY`)

The authenticator secrets are encrypted with `SECRETS_MASTER_KEY` from the server's `.env`. Keep a copy of it in your password manager. Never change it on a running server. If it is lost or changed, nobody can pass the code: reset every person with `npm run auth:reset-2fa -- <e-mail>` (the owner first) and each sets up the app again. A saved Telegram bot token must then be typed again too.
