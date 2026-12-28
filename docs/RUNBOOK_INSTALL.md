# Install the panel on a server and connect it to the domain

Russian version: `RUNBOOK_INSTALL.ru.md` (same steps, same numbers). This guide takes you from nothing to the panel running at `https://<your domain>` on your own server, with HTTPS, your owner account with two-factor sign-in, and encrypted backups at a second provider that are tested by restoring them. It is written for someone who is not a system administrator and works on Windows 11.

Plan about 3 hours for the first install, in a quiet moment: most of it is waiting (server creation, DNS, downloads). Do the steps in order and do not skip the checks: each one catches a problem while it is still easy to fix.

CI follows this guide on a clean machine on every change to it or to the server files, and every Monday (workflow «Install rehearsal»: steps 3–14 on a fresh Ubuntu 24.04 server, steps 15–31 on a clean machine, with the time of each step in its summary); the English and Russian versions must keep the same commands. In its runs of December 2026 the commands of steps 15–31 took about 3 minutes together: Docker about 75 seconds (step 15), downloading and starting the panel about 30 seconds (step 21), each backup step under 10 seconds (steps 27–30). On your server the downloads in steps 15 and 21 may take a few minutes more.

Related guides: updating to a new version `RUNBOOK_UPDATE.md`, bringing the panel back on a new server `RUNBOOK_RESTORE.md`, a lost phone or password `RUNBOOK_2FA.md`.

## How to read this guide

- A block marked **PowerShell (PC)** runs on your Windows PC: Start → type `PowerShell` → open «Windows PowerShell». A block marked **Server** runs in the PowerShell window that is connected to the server with `ssh` (from step 6 on).
- Copy a command whole and paste it with a **right click** in the PowerShell window, then press Enter. Wait until the prompt (`PS C:\…>` on the PC, `casa@…:~$` on the server) comes back before the next command.
- Words in angle brackets are yours to fill in: `<server IP>`, `<your domain>`, `<your e-mail>`. Paste such a command into Notepad first, replace the whole `<…>` (brackets included), then copy it from there.
- **Expected:** says what a command prints when it worked. If you see something else, look in «If something goes wrong» at the end before going on.
- Every password, key and code this guide makes goes into your password manager (for example Bitwarden or 1Password) the moment it appears, in a folder «Casa Prumo server». The table «What is kept where» at the end lists them.

## What you need

- A password manager with the folder «Casa Prumo server».
- Google Authenticator on your phone (App Store or Google Play).
- A payment card for the server (about R$ 44 a month for the Hostinger KVM 2 plan in Brazil, the plan you approved; any provider with Ubuntu 24.04, 2 CPU, 4 GB RAM and 40 GB disk or more works the same way).
- A name for the panel: a domain or subdomain whose DNS you can edit (for example `painel.<your domain>.com.br` at Registro.br). Until the company has its own domain, see the note in step 17.
- The version to install: GitHub → `iurii-pavlu/CasaPrumo` → Releases → the newest release. Its page has two lines, `CP_APP_IMAGE=…` and `CP_POSTGRES_IMAGE=…`, and a version number like `v0.2.0`.
- For step 25, a Backblaze account (free up to 10 GB; you can make it then).

## Part 1. Rent the server

1. **Order the server.** In the hosting panel (Hostinger: hPanel → VPS → buy KVM 2), choose:
   - location: **Brazil** (closest to Santa Catarina, and the data stays in Brazil);
   - operating system: **Ubuntu 24.04** without a control panel (plain OS);
   - a root password: let the password manager make one (20+ characters) and save it as «Server root password».

   Wait until the panel shows the server as running. Write down its **IPv4 address** (four numbers like `203.0.113.10`) in the password manager as «Server IP», and the **IPv6 address** if one is shown.
2. **Find the emergency console.** In the hosting panel, find the button that opens a terminal in the browser (Hostinger: VPS → «Browser terminal»). It works even if SSH is broken later; you will not need it if all goes well.

## Part 2. Connect from Windows with a key

3. **Check that Windows has SSH.** PowerShell (PC):
   ```powershell
   ssh -V
   ```
   **Expected:** a line like `OpenSSH_for_Windows_9.5p1, LibreSSL 3.8.2`. (If PowerShell says `ssh` is not recognized: Settings → System → Optional features → Add «OpenSSH Client», then open a new PowerShell.)
4. **Make your SSH key pair** (once per PC). PowerShell (PC):
   ```powershell
   ssh-keygen -t ed25519 -C "casa-prumo"
   ```
   It asks three things: the file (press Enter to accept `C:\Users\<you>/.ssh/id_ed25519`), then a passphrase twice. Make the passphrase in the password manager and save it as «SSH key passphrase»; it protects the key if the PC is stolen. (If it says the file already exists, you already have a key: answer `n` and use it.)
   **Expected:** `Your identification has been saved in …id_ed25519` and `Your public key has been saved in …id_ed25519.pub`, then a picture of random characters.
5. **Put the public key on the server.** PowerShell (PC), with your server IP:
   ```powershell
   Get-Content $HOME\.ssh\id_ed25519.pub | ssh root@<server IP> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
   ```
   The first time it asks `Are you sure you want to continue connecting (yes/no/[fingerprint])?`: type `yes`. Then it asks `root@<server IP>'s password:`: paste the root password (right click; nothing is shown) and press Enter.
   **Expected:** the prompt comes back with no error.
6. **Connect as root with the key.** PowerShell (PC):
   ```powershell
   ssh root@<server IP>
   ```
   It asks only for the key's passphrase (not the root password).
   **Expected:** a welcome text and a prompt like `root@srv123456:~#`. This window is now «the server».

## Part 3. Secure the server

From here until step 12, keep this window open: if a later step locks you out, it is the way back in.

7. **Update the system.** Server:
   ```bash
   apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
   ```
   **Expected:** a long list of downloads, ending without the word `E:` (an error). It can take a few minutes.
8. **Set the clock to Brazil's time** (the panel's own schedules already use São Paulo time; this makes the server's logs read the same). Server:
   ```bash
   timedatectl set-timezone America/Sao_Paulo && timedatectl
   ```
   **Expected:** `Time zone: America/Sao_Paulo (-03, -0300)` and `System clock synchronized: yes`.
9. **Make your own user `casa`** for daily work, so nobody signs in as root. Server:
   ```bash
   adduser --gecos "" casa
   ```
   It asks for a new password twice: make one in the password manager and save it as «Server user casa password» (`sudo` asks for it).
   **Expected:** `Adding new user 'casa'`… and the prompt back. Then give it administrator rights and your key. Server:
   ```bash
   usermod -aG sudo casa && install -d -m 700 -o casa -g casa /home/casa/.ssh && install -m 600 -o casa -g casa /root/.ssh/authorized_keys /home/casa/.ssh/authorized_keys && ls -l /home/casa/.ssh
   ```
   **Expected:** one line `-rw------- 1 casa casa … authorized_keys`.
10. **Check the new user in a second window.** Open a **new** PowerShell window (PC) and run:
    ```powershell
    ssh casa@<server IP>
    ```
    **Expected:** only the key's passphrase is asked, then a prompt `casa@srv123456:~$`. In that new window run:
    ```bash
    sudo whoami
    ```
    It asks `[sudo] password for casa:` (the «Server user casa password»). **Expected:** `root`. If both worked, close the root window with `exit`; from now on every Server command runs in the `casa` window.
11. **Allow only keys, and no root sign-in.** Server:
    ```bash
    printf 'PermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\n' | sudo tee /etc/ssh/sshd_config.d/00-casa-prumo.conf
    sudo sshd -t && sudo systemctl restart ssh && sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) '
    ```
    **Expected:** the three lines you wrote, then `permitrootlogin no`, `passwordauthentication no`, `kbdinteractiveauthentication no` (in any order).
12. **Check that you can still get in, and root cannot.** Keep the `casa` window open. In another **new** PowerShell window (PC):
    ```powershell
    ssh casa@<server IP> "echo ok"
    ssh root@<server IP> "echo ok"
    ```
    **Expected:** the first prints `ok`; the second prints `root@<server IP>: Permission denied (publickey).` If the first fails, fix it from the still-open `casa` window (or the browser terminal of step 2) before closing anything: `sudo rm /etc/ssh/sshd_config.d/00-casa-prumo.conf && sudo systemctl restart ssh` undoes step 11.
13. **Turn on the firewall**: only SSH (22) and the web (80, 443) come in. Server:
    ```bash
    sudo ufw default deny incoming && sudo ufw default allow outgoing && sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443 && sudo ufw --force enable && sudo ufw status verbose
    ```
    **Expected:** `Status: active`, `Default: deny (incoming), allow (outgoing)`, and `ALLOW IN` lines for `22/tcp (OpenSSH)`, `80/tcp` and `443`, each also with `(v6)`. (Docker opens ports by itself, past this firewall; the panel's settings open only 80 and 443, the same ports, and the database and file storage are not reachable from outside at all. Step 21 checks it.)
14. **Install security updates automatically, and block password guessing.** Server:
    ```bash
    sudo apt-get install -y unattended-upgrades fail2ban python3-systemd
    printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' | sudo tee /etc/apt/apt.conf.d/20auto-upgrades
    printf '[sshd]\nbackend = systemd\n' | sudo tee /etc/fail2ban/jail.d/casa-prumo.local
    sudo systemctl enable fail2ban && sudo systemctl restart fail2ban && sleep 3 && sudo fail2ban-client status sshd
    ```
    **Expected:** the two `APT::Periodic` lines, `[sshd]` and `backend = systemd` (fail2ban reads the sign-in attempts from the system journal, so it works whether or not the server keeps the old log files), then `Status for the jail: sshd` with `Journal matches:` and `Currently banned: 0` (or a small number: bots try all the time; those addresses are blocked for 10 minutes). The server installs security fixes every day by itself. It does not restart by itself: when you connect and see `*** System restart required ***`, run `sudo reboot` at a quiet hour; the panel starts again by itself within about 2 minutes (the go-live checklist tests it).

## Part 4. Docker

15. **Install Docker and git.** Server:
    ```bash
    sudo apt-get install -y ca-certificates curl git
    curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker casa
    ```
    **Expected:** the installer ends with a text about `rootless mode` (you do not need it) and the prompt. Then **disconnect** (`exit`) and connect again (`ssh casa@<server IP>`), so `casa` may use Docker without `sudo`. Server:
    ```bash
    docker --version && docker compose version && docker run --rm hello-world
    ```
    **Expected:** `Docker version 2…`, `Docker Compose version v2.…`, and `Hello from Docker!` in the text.

## Part 5. The panel's files and settings

16. **Get the panel's server files** at the version you install (replace `v0.2.0` with the number on the release page). Server:
    ```bash
    git clone https://github.com/iurii-pavlu/CasaPrumo.git ~/casa-prumo && cd ~/casa-prumo && git checkout v0.2.0
    ```
    **Expected:** `Cloning into '/home/casa/casa-prumo'...`, then a note about `'detached HEAD' state` (normal: it means this exact version). Every Server command from now on runs in this folder; after each new connection, first run `cd ~/casa-prumo`.
17. **Point the panel's name at the server (DNS).** Do it now: it can take from a few minutes to some hours to spread, and the next steps fill that time. At your domain's DNS (Registro.br: your domain → DNS → edit the zone; or wherever the domain's DNS is hosted), add:
    - a record of type **A**, name `painel` (or the name you chose), value `<server IP>`, TTL 3600 (or the lowest offered);
    - only if the hosting panel showed an IPv6 address in step 1: a record of type **AAAA**, same name, value that IPv6 address. If unsure, leave AAAA out: a wrong AAAA stops HTTPS, a missing one does not.

    The full name, for example `painel.<your domain>.com.br`, is «your domain» in the rest of this guide. (Until the company has its own domain: Hostinger shows the server's own name, like `srv123456.hstgr.cloud`, on the VPS overview. You can use it as your domain for now if step 20 shows it pointing at your server IP; changing to the real name later is step 18's `CP_DOMAIN` line and `docker compose -f deploy/compose.yml up -d --no-build --wait`.)
18. **Make the settings file `deploy/.env` with new passwords.** Server (one block; it makes every password itself and shows none):
    ```bash
    cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
    for k in POSTGRES_PASSWORD APP_DB_PASSWORD S3_SECRET_ACCESS_KEY; do sed -i "s/^$k=\$/$k=$(openssl rand -hex 24)/" deploy/.env; done
    for k in BETTER_AUTH_SECRET SECRETS_MASTER_KEY; do sed -i "s/^$k=\$/$k=$(openssl rand -hex 32)/" deploy/.env; done
    grep -cE '^(POSTGRES_PASSWORD|APP_DB_PASSWORD|S3_SECRET_ACCESS_KEY|BETTER_AUTH_SECRET|SECRETS_MASTER_KEY)=[0-9a-f]{48,64}$' deploy/.env
    ```
    **Expected:** `5`. Now fill in the three lines that are yours: open the file with
    ```bash
    nano deploy/.env
    ```
    and, with the arrow keys, go to each line and type after the `=` (paste with a right click):
    - `CP_APP_IMAGE=` the whole `CP_APP_IMAGE` line's value from the release page (it ends in `@sha256:` and 64 characters);
    - `CP_POSTGRES_IMAGE=` the same for `CP_POSTGRES_IMAGE`;
    - `CP_DOMAIN=` your domain without `https://`, e.g. `painel.example.com.br`.

    Leave every line under `Optional` empty for now (step 27 fills the backup ones; Telegram, Banco Inter and mail come with their own tasks). Save with **Ctrl+O**, **Enter**, and leave with **Ctrl+X**. Then check the file. Server:
    ```bash
    docker compose -f deploy/compose.yml config -q && [ "$(grep -cE '^CP_(APP|POSTGRES)_IMAGE=ghcr\.io/.+@sha256:[0-9a-f]{64}$' deploy/.env)" = 2 ] && echo "deploy/.env OK" || echo "deploy/.env NOT OK"
    ```
    **Expected:** `deploy/.env OK`. With `NOT OK`: a line above it like `required variable … is missing a value: set … in deploy/.env` names a line still empty; with no such line, one of the two `CP_…_IMAGE` lines is not copied whole (it must start with `ghcr.io/` and end in `@sha256:` and 64 characters). Open the file again and fix it.
19. **Save a copy of `deploy/.env` in the password manager.** Server:
    ```bash
    cat deploy/.env
    ```
    Select the whole text in the window with the mouse, copy it (Ctrl+C in PowerShell copies a selection), and save it in the password manager as a secure note «deploy/.env». It holds `SECRETS_MASTER_KEY`: without it, a restore makes everyone set up Google Authenticator again (`RUNBOOK_2FA.md`), and the closed archives of erased clients never open again. Update this copy every time you change the file.

## Part 6. Start the panel

20. **Check that the name points here.** PowerShell (PC):
    ```powershell
    Resolve-DnsName <your domain> -Type A -Server 8.8.8.8
    Resolve-DnsName <your domain> -Type A -Server 1.1.1.1
    ```
    **Expected:** both show your server IP under `IPAddress`. If one says `DNS name does not exist` or shows another address, wait 15 minutes and try again; do not go on before both agree. (Starting earlier makes the HTTPS certificate fail, and Let's Encrypt then makes you wait up to an hour.)
21. **Download and start everything.** Server:
    ```bash
    docker compose -f deploy/compose.yml pull
    docker compose -f deploy/compose.yml up -d --no-build --wait --wait-timeout 300
    docker compose -f deploy/compose.yml ps
    ```
    **Expected:** `pull` ends with lines `✔ … Pulled`. `up` creates the database, runs the migrations and starts the rest, and ends with `✔ Container casa-prumo-prod-… Healthy` / `Started` lines and no error. `ps` lists `app`, `backup-agent`, `caddy`, `postgres`, `storage` and `worker`, each `Up`, with `(healthy)` where shown. Then check from the PC that only the web is open. PowerShell (PC):
    ```powershell
    Test-NetConnection <server IP> -Port 443 | Select-Object TcpTestSucceeded
    Test-NetConnection <server IP> -Port 5432 | Select-Object TcpTestSucceeded
    ```
    **Expected:** `True` for 443 and `False` for 5432 (the database; the second check takes about 20 seconds).
22. **Check HTTPS.** PowerShell (PC) (type `curl.exe`, with `.exe`: plain `curl` in PowerShell is another command):
    ```powershell
    curl.exe -sS https://<your domain>/api/health
    curl.exe -sSI http://<your domain> | Select-String "HTTP/|Location"
    ```
    **Expected:** `{"status":"ok"}`; then `HTTP/1.1 308 Permanent Redirect` and `Location: https://<your domain>/` (plain http is sent to https). Open `https://<your domain>` in the browser: the lock icon is shown and the page «Вход в панель» opens. Caddy, the proxy in front of the panel, got the certificate from Let's Encrypt and renews it by itself; keep ports 80 and 443 open for that.

## Part 7. Your owner account and two-factor sign-in

23. **Make the owner account** (once; the panel has no sign-up page and no default password). Make your panel password in the password manager first (20+ characters), saved as «Panel owner password». Server, with your e-mail and name:
    ```bash
    sh deploy/panel.sh owner-create <your e-mail> "<Your full name>"
    ```
    The panel's language is Russian; add `--locale pt-BR` at the end for Portuguese. It asks `Password for <your e-mail> (at least 10 characters):` and `Repeat it:`: paste the password each time (nothing is shown) and press Enter.
    **Expected:** `Owner created: <Your full name> <<your e-mail>>. Sign in at the panel's address; it then shows how to set up Google Authenticator.` Running it again prints `An owner already exists, so this command does nothing…` and changes nothing.
24. **Sign in and connect Google Authenticator.** In the browser, `https://<your domain>` → «Вход в панель»: your e-mail and password → «Войти». The panel shows «Подключите Google Authenticator»: in the app on your phone tap «+» → «Сканировать QR-код», point the camera at the code, type the 6 digits the app shows, and press «Подключить». The panel then shows «Резервные коды»: press «Скопировать коды», save them in the password manager as «Panel owner backup codes», and press «Коды сохранены, продолжить». Each code lets you in once without the phone (`RUNBOOK_2FA.md`).
    **Expected:** the panel's home screen. Sign out (your name → «Выйти») and sign in again with password and a fresh code from the app, to be sure the phone works.

## Part 8. Backups at a second provider

The server already makes a backup every night and keeps the database's every change (step 21 started it), but only on this server. These steps add the encrypted copy at Backblaze B2, so a lost server loses at most a few minutes (`RUNBOOK_RESTORE.md`).

25. **Make the Backblaze bucket and key.** At backblaze.com make an account (B2 Cloud Storage, free up to 10 GB), then:
    - **Buckets → Create a Bucket**: a name that nobody else uses, e.g. `casa-prumo-backup-<a few random letters>`; Files in Bucket: **Private**; Default Encryption: Enable; Object Lock: Disable. Save the name as «B2 bucket». On the bucket's card, copy the **Endpoint** (like `s3.us-east-005.backblazeb2.com`) and save it as «B2 endpoint».
    - On the bucket's card, **Lifecycle Settings** → «Keep prior versions for this number of days» → `7` → Update. (A delete then only hides a backup for a week, so a mistake or an intruder cannot destroy them at once.)
    - **Application Keys → Add a New Application Key**: name `casa-prumo-server`; Allow access to Bucket(s): only your bucket; Type of Access: **Read and Write**; leave the rest. The page shows `keyID` and `applicationKey` **once**: save both as «B2 keyID» and «B2 applicationKey».
26. **Make the backup encryption key on your PC** (never on the server: the server only gets the public half, so even someone who takes the server cannot open the backups). PowerShell (PC):
    ```powershell
    winget install --id FiloSottile.age
    ```
    **Expected:** `Successfully installed`. Close PowerShell and open a new one, then:
    ```powershell
    age-keygen -o "$HOME\Documents\casa-prumo-backup.key"
    Get-Content "$HOME\Documents\casa-prumo-backup.key"
    ```
    **Expected:** `Public key: age1…` and then three lines: `# created: …`, `# public key: age1…` and `AGE-SECRET-KEY-1…`. Save all three lines in the password manager as a secure note «Backup private key (age)». Make a second copy outside the password manager (print it, or a USB stick kept at home): **without this key no backup can ever be opened.** Then delete the file from the PC:
    ```powershell
    Remove-Item "$HOME\Documents\casa-prumo-backup.key"
    ```
27. **Give the server the bucket and the public key.** Server:
    ```bash
    nano deploy/.env
    ```
    Fill in these lines (the public key is the `age1…` value, **not** the `AGE-SECRET-KEY` line; the server refuses a private key):
    ```
    BACKUP_S3_ENDPOINT=https://<B2 endpoint>
    BACKUP_S3_BUCKET=<B2 bucket>
    BACKUP_S3_ACCESS_KEY_ID=<B2 keyID>
    BACKUP_S3_SECRET_ACCESS_KEY=<B2 applicationKey>
    BACKUP_AGE_RECIPIENT=<age1… public key>
    ```
    Save (Ctrl+O, Enter, Ctrl+X), update the «deploy/.env» copy in the password manager (step 19), and apply it. Server:
    ```bash
    docker compose -f deploy/compose.yml up -d --no-build --wait --wait-timeout 300 && sh deploy/backup.sh status
    ```
    **Expected:** `WAL archiving OK: …` and `Offsite copy ON: …`.
28. **Make the first full backup and its offsite copy.** Server:
    ```bash
    sh deploy/backup.sh
    sh deploy/backup.sh files
    ```
    **Expected:** `Done: base_…`, then `Copying offsite, encrypted (…backblazeb2.com)…` and `Offsite copy OK (…): N file(s) sent now…`; the second command ends with a line about the files copied offsite (few or none on a new panel). In the Backblaze bucket's file browser a folder `pg` now exists.
29. **Test the backup by restoring it.** Server:
    ```bash
    sh deploy/backup.sh restore-test
    ```
    **Expected:** `Restore test base_…: OK in N s, …` and every line under it `ok` or `skipped`. The live database is only read: the test restores into a separate scratch database. From now on the worker repeats this test by itself on the first Sunday of every month at 04:00, copies new backup files offsite within 5 minutes, and the photos and files every night at 03:20.
30. **Prove that your private key opens the offsite copy** (recommended before the team starts; about 30 minutes, on your PC with Docker Desktop). Follow «Practising on the PC» in `RUNBOOK_RESTORE.md` with the same five `BACKUP_*` values in the PC's `.env` and the key from the password manager: `offsite-restore` must end with `Done: database …, N file(s) decrypted`. This is the only check that the key you saved is the right one. Afterwards empty the five values in the PC's `.env` and delete the practice copy, as that section says. (The full rehearsal on a second server is in `RUNBOOK_RESTORE.md`, «Rehearsal».)

## Part 9. Before the team uses it

31. **Load the cities and the price list** (once; about 10 minutes). The panel starts with no cities, services or prices, so no lead or quote can be made yet. The file `deploy/starting-data.json` holds them, each value with its `source`: the project's documents, or your word. Values marked `placeholder` in their `source` stand in until you set your own: the B2B prices (to agree with partners), the consumables estimate of each service (R$ 0 for now) and the fuel cost of a visit (R$ 5,79 a litre, 10 km a litre, an assumed distance). Make your own copy (git ignores it, so updates do not touch it; `--update=none` never overwrites a copy you already filled in) and check it. Server:
    ```bash
    cp --update=none deploy/starting-data.json deploy/starting-data.local.json
    sh deploy/panel.sh starting-data deploy/starting-data.local.json --check
    ```
    **Expected:** `The file is not ready (1 problem(s)); nothing changed:` and `confirmedByOwner: …`: nothing is loaded until you confirm it. Open your copy:
    ```bash
    nano deploy/starting-data.local.json
    ```
    Read every price and name, and change any you know better, in reais (`320` is R$ 320,00; `12.5` is R$ 12,50, with a dot); a `null` means a value you must type. The retail prices come from the agreed screens; the three washing prices, per square metre, are placeholders. When all is right, change `"confirmedByOwner": false` to `"confirmedByOwner": true`. Save (Ctrl+O, Enter, Ctrl+X) and run the check again (the second command of the first block) until it prints `File OK: 5 cities, 3 stages, 5 price steps, 7 services, 0 templates. Nothing written (--check).` Then load it. Server:
    ```bash
    sh deploy/panel.sh starting-data deploy/starting-data.local.json
    ```
    **Expected:** `Starting data loaded: 5 cities, 3 stages, 5 price steps, 7 services, 0 templates.` Reports → «Журнал и копии» shows it. Running it again prints `Starting data is already there (…)` and changes nothing. Save a copy of your file in the password manager as a note «Starting data» (`cat deploy/starting-data.local.json`, select, copy).
32. **What still runs on a stand-in.** The panel starts with real sign-in and its own database; the outside services whose lines in `deploy/.env` are empty run on stand-ins until their task connects them:
    - **Banco Inter Pix** (B-25b): the panel's Pix codes are not real yet. **Do not send a Pix code from the panel to a client** until Banco Inter is connected; take payments the way you do today.
    - **E-mail**: nothing is sent. Invite people with Settings → «Пользователи и права» → «+ Пригласить» and send them the link it shows yourself (WhatsApp); a forgotten password is reset on the server with `sh deploy/panel.sh set-password <their e-mail>`.
    - **Telegram** (B-31): no notifications yet.
33. **Invite the team** (Settings → «Пользователи и права» → «+ Пригласить», one person at a time, with their role). Each person opens the link, sets a password, signs in and connects Google Authenticator as in step 24. Ask each to save their backup codes.
34. **Set up the outside check** (10 minutes, free). The server warns you itself when its disk, memory or processor run short (Settings → Server, and an urgent Telegram message), but it cannot tell you that it is down. A free outside service can:
    1. Create a free account at [UptimeRobot](https://uptimerobot.com) (the free plan allows business use, checks every 5 minutes and alerts by e-mail and the UptimeRobot phone app; Telegram alerts need a paid plan).
    2. **New monitor** → type **Keyword**, URL `https://<your domain>/api/health`, keyword `ok`, alert when the keyword is **not** found. Name it «Casa Prumo».
    3. A second **New monitor** the same way, URL `https://<your domain>/api/health?jobs=1`, keyword `ok`. Name it «Casa Prumo: фоновые задачи». It goes off when the background worker stops (backups, Pix checks, Telegram messages), which the panel cannot tell you itself.
    4. Alert contacts: your e-mail; install the UptimeRobot app on your phone and turn on its notifications.
    5. **Check it:** both monitors show **Up** within 5 minutes. To see an alert once, stop the panel at a quiet hour (`docker compose -f deploy/compose.yml stop app`), wait for the e-mail (up to 10 minutes), then `docker compose -f deploy/compose.yml start app`; the same with `worker` in place of `app` for the second monitor (its e-mail can take up to 15 minutes).
    `/api/health` answers only `ok` or `unavailable`, never anything about your data, so a public check is safe.
35. **Install the updater** (once; 2 minutes). It lets you install a new version from the panel (Settings → «Сервер и обновления», with your password and a code): a small service on the server makes a backup, installs the version, watches it for 5 minutes and, if the new version misbehaves, puts the previous one back by itself, leaving the database as it is (`RUNBOOK_UPDATE.md`). Server:
    ```bash
    sudo sh deploy/updater/setup.sh
    docker compose -f deploy/compose.yml up -d --no-build --wait --wait-timeout 300
    sudo python3 /usr/local/lib/casaprumo-updater/casaprumo-updater.py ask health
    ```
    **Expected:** `Made /etc/casaprumo-updater/config with a new shared secret.`, `Wrote UPDATER_SHARED_SECRET to deploy/.env.` and `The updater is running: /run/casaprumo-updater/agent.sock…`; `up` ends with no error (the worker starts again to read the new line); `ask health` prints `"ok": true` and `"version": "0.2.0"` (the version of step 16). Within a minute the panel shows the same: Settings → «Сервер и обновления» says «Установлена» with that version, and no yellow note about the updater above it. `deploy/.env` now has the line `UPDATER_SHARED_SECRET=`: update its copy in the password manager (step 19). With `The updater did not start`, send the developer the output of `sudo journalctl -u casaprumo-updater -n 50`; the panel works without the updater, and you update it by hand (`RUNBOOK_UPDATE.md`).
36. **Go through the go-live checklist** below with the team's first day in mind.

## Updates and routine care

- **New version:** Settings → «Сервер и обновления» installs it when you press the button and confirm with your password and a code (the updater, step 35); `RUNBOOK_UPDATE.md` has the same steps by hand (about 10 minutes, with a backup first). The server never updates the panel by itself.
- **Every week** (2 minutes): connect, `cd ~/casa-prumo`, then `docker compose -f deploy/compose.yml ps` (every service `Up`) and `sh deploy/backup.sh status` (`WAL archiving OK` and `Offsite copy ON`). Settings → «Резервные копии» shows the same in the panel.
- **When `*** System restart required ***` appears** at sign-in: `sudo reboot` at a quiet hour, wait 2 minutes, open the panel.
- **Server health**: Settings → Server shows the processor, memory and disk now and over the last 24 hours, and the last incident; the server sends an urgent Telegram message by itself when disk free drops below 15%, memory stays above 90% or the processor is overloaded.
- **Disk space**: `df -h /` (the `Use%` of `/` should stay under 80%). The logs are capped; backups older than 7 daily / 4 weekly / 12 monthly are deleted by themselves.
- **Never** run `docker compose … down -v`, `docker volume rm` or `docker system prune --volumes` on the server: they delete the database and the files. `docker compose -f deploy/compose.yml down` (without `-v`) only stops the panel; `up -d --no-build --wait` starts it again with all data.

## Go-live checklist

Tick each before the team starts using the panel for real work:

- [ ] `https://<your domain>` opens with the lock icon; `/api/health` answers `{"status":"ok"}` (step 22).
- [ ] You sign in with password and a code; backup codes saved (step 24).
- [ ] `ssh root@<server IP>` is refused, `ssh casa@<server IP>` works (step 12); `sudo ufw status` is `active` (step 13).
- [ ] `sh deploy/backup.sh status` shows `WAL archiving OK` and `Offsite copy ON`; `restore-test` said `OK` (steps 27–29).
- [ ] The private age key is in the password manager **and** in a second place; step 30 opened the offsite copy with it.
- [ ] The password manager has every line of «What is kept where» below.
- [ ] Restart test: `sudo reboot`, wait 2 minutes, the panel opens and you can sign in.
- [ ] The cities and the price list are loaded with your confirmed prices (step 31).
- [ ] The team members signed in with their own 2FA (step 33).
- [ ] Everyone knows that Pix from the panel is not live yet (step 32).
- [ ] The outside check shows **Up** and its alert reached your e-mail and phone (step 34).
- [ ] `sudo sh deploy/updater/setup.sh status` shows `active (running)` (step 35).

**Rollback.** For the first week, keep your current way of working (spreadsheet, notes) alongside the panel for money matters. If the panel misbehaves in a way that blocks work: tell the team to go back to the old way, note what was entered on paper meanwhile, and send the developer `docker compose -f deploy/compose.yml logs --since 2h app worker` (copy from the window). Nothing entered in the panel is lost by stopping: `docker compose -f deploy/compose.yml down` stops it and keeps every byte; `up -d --no-build --wait` brings it back. A bad update goes back as `RUNBOOK_UPDATE.md` «If something goes wrong» says. Do not delete the server or its volumes while a rollback is possible.

## If something goes wrong

| What you see | Why | What to do |
| --- | --- | --- |
| `ssh: connect to host … port 22: Connection timed out` | Wrong IP, the server is off, or the firewall has no SSH rule | Check the IP in the hosting panel. Open the browser terminal (step 2), sign in as `casa`, run `sudo ufw allow OpenSSH && sudo ufw status`. |
| `Permission denied (publickey)` for `casa` | The key is not on the server for `casa`, or another PC | From the browser terminal: repeat step 9's second command as root (`sudo -i` first if signed in as `casa`). Use the PC that made the key (step 4). |
| `WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!` | The server was reinstalled (or someone is in the way) | If you reinstalled it: PowerShell (PC) `ssh-keygen -R <server IP>`, then connect again. If you did not: stop and ask for help. |
| `permission denied while trying to connect to the Docker daemon socket` | You did not reconnect after step 15 | `exit`, `ssh casa@<server IP>`, `cd ~/casa-prumo`, repeat. |
| `required variable X is missing a value` | That line of `deploy/.env` is empty | `nano deploy/.env`, fill in X, save, repeat the step. |
| `pull` says `denied` or `unauthorized` | The images on GitHub are still private | `RUNBOOK_UPDATE.md`, «If something goes wrong», makes them public once. |
| `up` ends with `container … is unhealthy` or `service "migrate" didn't complete successfully` | The panel or the migrations failed | `docker compose -f deploy/compose.yml logs --tail 100 migrate app worker` and send the text to the developer. Nothing is lost; repeat step 21 after the fix. |
| The browser says the connection is not private, or `curl.exe` says `SSL` / `could not resolve` | The name does not point here yet, port 80 is closed, or a wrong AAAA record | Step 20 again; `sudo ufw status` must allow 80; remove a doubtful AAAA record. Then `docker compose -f deploy/compose.yml logs --tail 50 caddy` shows the certificate attempts. After 5 failed attempts in an hour Let's Encrypt makes you wait an hour: fix the cause, wait, then `docker compose -f deploy/compose.yml restart caddy`. |
| `/api/health` answers `{"status":"unavailable"}` | The panel cannot reach the database | `docker compose -f deploy/compose.yml ps`; `docker compose -f deploy/compose.yml logs --tail 100 app postgres` to the developer. |
| `owner-create`: `An owner already exists` | It was already made | Nothing to do. Lost password: `sh deploy/panel.sh set-password <your e-mail>`. |
| `starting-data`: `The file is not ready` | A value is still `null`, `confirmedByOwner` is not `true`, or a typo (each line names the place) | `nano deploy/starting-data.local.json`, fix the named places, repeat step 31's check. Nothing was written. |
| `starting-data`: `Cannot read … as JSON` | A comma, quote or bracket was lost while editing | The message names the place; compare your copy with `deploy/starting-data.json`. |
| `starting-data`: `Starting data is already there` | It was already loaded | Nothing to do: it runs once. |
| «+ Новая заявка» says the city is unknown, or the quote has no services | Step 31 was not done | Step 31. |
| `The password must be 10 to 128 characters` | Too short | Repeat step 23 with a longer password. |
| «Неверный e-mail или пароль» | Wrong password or e-mail | `sh deploy/panel.sh set-password <your e-mail>` sets a new one. |
| The 6-digit code is always refused | The phone's clock is off | On the phone, set date and time to automatic. On the server, `timedatectl` must say `System clock synchronized: yes`. Lost phone: `RUNBOOK_2FA.md`. |
| `Offsite copy: OFF` after step 27 | A `BACKUP_*` line is empty, or step 27's `up` was not run | Check the five lines, then step 27's last command again. |
| The backup stops with `InvalidAccessKeyId`, `AccessDenied` or `403` | Wrong B2 key, or the key is not for that bucket | Make a new application key for the bucket (step 25), put it in step 27's lines. |
| `BACKUP_AGE_RECIPIENT` refused as a private key | You pasted the `AGE-SECRET-KEY` line | Put the `age1…` public key there; keep the secret only in the password manager. |
| `df -h /` shows `Use%` over 90% | Old images or a large restore folder | Send `docker system df` to the developer before deleting anything; never delete volumes. |

## What is kept where

| What | Where | Needed for |
| --- | --- | --- |
| Server IP, root password, hosting login | Password manager | Hosting panel, browser terminal |
| SSH key passphrase | Password manager (the key itself stays on the PC in `.ssh`) | Every `ssh` |
| Server user `casa` password | Password manager | `sudo` |
| Copy of `deploy/.env` (all server passwords, `SECRETS_MASTER_KEY`, B2 key) | Password manager; the original only on the server | Restore, a new server |
| Panel owner password and backup codes | Password manager | Signing in without the phone |
| Backblaze login, bucket, endpoint, keyID, applicationKey | Password manager | Offsite backups, restore |
| Your starting data (`deploy/starting-data.local.json`: prices, cities) | Server and password manager | Knowing what was loaded |
| Backup private key (age, `AGE-SECRET-KEY-1…`) | Password manager **and** an offline copy; never on the server | Opening any offsite backup |
