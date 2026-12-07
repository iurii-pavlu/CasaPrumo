# ADR 0001 — Phone testing over home Wi-Fi, no hosting in Phase A

Status: accepted · 07/12/2026 · task A-09

## Context

Phase A ends when the owner and the installer have tried the prototype on their phones (gate A1, task A-18). The owner chose testing over home Wi-Fi (answer Q10 in `docs/00_questions.md`); hosting and a domain come at the end of Phase B (VPS in Brazil). Any hosting or preview deployment needs the owner's approval first.

## Decision

- `npm run preview:lan` builds the app and serves it on all interfaces (`0.0.0.0`, port 3000). It prints the PC's Wi-Fi address, e.g. `http://192.168.0.12:3000`, to open on the phone. Production mode is fast on a phone.
- `npm run dev:lan` does the same with the dev server (live reload while fixing things). It passes the Wi-Fi address to `allowedDevOrigins` through `CP_LAN_HOSTS`, because Next.js 16 blocks dev assets for other origins.
- Both are plain Node scripts (`scripts/lan.mts`), so they work in PowerShell on Windows 11.
- PWA basics now: web manifest (`/manifest.webmanifest`), icons from the logo (192, 512, Apple touch icon), theme colour, standalone display. No service worker yet: offline support is A-35.

## Consequences

- Phones must be on the same Wi-Fi as the PC, and the PC must be on. Windows asks once to allow Node.js on private networks.
- Over plain `http://` on the LAN, Android Chrome offers "Add to home screen" as a shortcut, not a full app install (that needs HTTPS). iPhone "Add to Home Screen" works. Full install comes with HTTPS on the VPS.
- Optional later, only with the owner's approval: a private preview (for example Cloudflare Pages behind Cloudflare Access, free tier).
