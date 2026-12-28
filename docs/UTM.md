# Campaign codes and links

> **Кратко (RU).** У каждой рекламной кампании свой код, например `IG05`. Создай кампанию в «Маркетинг → Кампании», скопируй готовую ссылку WhatsApp и поставь её в рекламу. Клиент открывает чат с текстом «Olá! Quero um orçamento (IG05)». Вставь этот текст в «+ Новая заявка», и панель сама поймёт, откуда пришёл клиент. Код не меняй и не используй второй раз: закрытая кампания продолжает считать свои заявки. Если реклама ведёт на сайт, там же возьми ссылку с UTM-метками. Расходы вноси за день вручную или загружай CSV из рекламного кабинета; начни название кампании там с её кода, и она найдётся сама.

How an ad is tied to the client it brings (C-01). The panel builds both links in Marketing → «Кампании»; do not type them by hand. Code: `src/features/marketing/campaign-logic.ts`.

## 1. The code

- 2–5 capital letters, then up to 3 digits: `IG05`, `GA02`. The same rule as the text parser of the lead form (`parseWaText`), so every code is found in a pasted chat.
- One campaign, one code, for good. The database refuses to change a code or delete a campaign: leads, clients and funnel events keep the code as text (`campaign_code`).
- Two cities or two very different ads: two campaigns, two codes. Otherwise their results cannot be told apart.
- An ended campaign is closed, not deleted. An old link still opens WhatsApp, and its lead still counts for that campaign.
- `IGDM` is taken by the Instagram Direct bot (docs/BACKEND.md §21).

The form suggests the channel's next free code:

| Channel (`campaigns.channel`) | Codes | Lead source (`leads.source`) | `utm_source` | `utm_medium` |
|---|---|---|---|---|
| Meta Ads, Instagram and Facebook (`meta`) | `IG01`… | `ig_ads` | `meta` | `paid_social` |
| Google Ads (`google_ads`) | `GA01`… | `google_ads` | `google` | `cpc` |
| Google Maps profile (`google_maps`) | `GM01`… | `google_maps` | `google_maps` | `organic` |
| Anything else: flyer, QR code, profile link (`other`) | `CP01`… | `other` | `other` | `link` |

## 2. The WhatsApp link

`https://wa.me/<company number>?text=Olá! Quero um orçamento (IG05)`, with the text URL-encoded, the brackets too: chat apps cut a plain `)` off the end of a link.

- The number is the company's phone in Settings → «Компания» → «Реквизиты». Until it is there the panel shows no link. After the number changes, copy the links again and replace them in the ads.
- The client may edit the text before sending. Without the code the lead is typed with its source chosen by hand.

## 3. The lead

- «+ Новая заявка»: paste the chat, or type the code. A known code fills the source. The server does the same when the source was left at «Другое»; a source chosen by a person is kept.
- An unknown code is saved as typed. When its campaign is entered later, the lead counts for it at once: the tie is the code itself (`leads.campaign_code` = `campaigns.code`).

## 4. The site link (UTM)

For an ad that opens a page of the site instead of WhatsApp: paste the page's address, copy the result.

`https://<page>?utm_source=meta&utm_medium=paid_social&utm_campaign=IG05`

- `utm_campaign` is always the campaign code, in capitals: Google Analytics tells `IG05` from `ig05`.
- `utm_content` (which picture or text) may be added by hand; the panel does not use it.
- Never put UTM parameters on links inside the site: they would overwrite where the visitor came from.
- When the site exists, its WhatsApp button must put the visitor's `utm_campaign` code in brackets at the end of the prefilled text, so the lead is tied to the campaign the same way.
- The same button must send the Google Analytics event `whatsapp_click` on every press (C-24): the panel counts these as «Клики в WhatsApp». No client data goes into the event. The property's time zone must be São Paulo (GMT-03:00), or the panel refuses its days.
- ChatGPT Ads (docs/BACKEND.md §22) get their own channel if that test ever starts.

## 5. The spend (C-04)

- Put the code in the campaign's name on the platform: `IG05 Cortinas · Reels`. A CSV then finds its campaign by itself. A code without digits is found only in brackets: `Suporte (TV)`.
- Meta Ads Manager: level «Campaigns», breakdown by day, export as CSV. Google Ads: report «Campaigns» with the segment «Day», download as CSV. Without the days the file is refused.
- Marketing → «Кампании» → «Загрузить CSV». The check shows which days are new and which change; the same file twice changes nothing.
- One file should hold everything a campaign spent on its days: a day imported again replaces what was there. Several platform campaigns with one code in one file are added up.
- Once Meta Ads is connected (C-20), the same code brings the spend in by itself every morning. A campaign without a code is listed on Marketing → «Кампании» with its amount until its name gets one; changing the code moves the spend of the last 28 days to the other campaign. Archive an ended campaign on Meta instead of deleting it: a deleted one is no longer listed.
- The same for Google Ads (C-23), with codes like «GA02 TV» and the last 35 days. Google keeps listing a removed campaign.
- Spend here is for the price of a lead and of a client only. The money itself goes to Finance once, as the card charge (category «Реклама»).
