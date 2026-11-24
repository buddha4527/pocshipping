# POC Quote Desk — setup guide

The Quote Desk is a Google Sheet + script that runs the whole quote process:

1. Customer sends an enquiry on pocshipping.com (sea or air) → saved in the **Enquiries** tab with a reference like `POC-261124-AB12`. You get an email.
2. The script emails the enquiry to the matching **agents** (customer name/phone/email are hidden). The reference is in the subject.
3. Every 10 minutes it reads agent replies from Gmail → **Agent Quotes** tab. You get an email with the rate.
4. It takes the cheapest rate (or the one you tick), adds the customer's markup → **selling price**. You get an **Approve** email.
5. Tap **Approve → Yes, send it** (works on phone) → the customer gets a professional quote email.
6. No reply after 3 days → one polite follow-up is sent automatically. Every morning you get a summary.

Time to set up: about 30 minutes. Cost: free.

---

## Step 0 — Decide the email account

The script runs inside **one Google (Gmail) account**. Agents' replies must arrive in that Gmail.

- **Simplest:** use your uncle's Gmail (or create `pocshipping.quotes@gmail.com`). Leave `FROM_ALIAS` empty. Emails go out from that Gmail.
- **More professional (recommended later):** emails go out as `sales@pocshipping.com` (Zoho):
  1. **Zoho Mail → Settings → Mail Forwarding** → forward `sales@pocshipping.com` to the Gmail (keep a copy in Zoho). Verify the code Zoho sends.
  2. **Gmail → Settings → Accounts → "Send mail as" → Add another email address** → `sales@pocshipping.com`, SMTP server `smtppro.zoho.com` (or `smtppro.zoho.in` if your Zoho account is on the India server), port 465, SSL, Zoho login (use a Zoho *app-specific password* if 2-step login is on).
  3. Put `sales@pocshipping.com` in `FROM_ALIAS` in the Settings tab.
  - Note: some free Zoho plans don't allow forwarding/SMTP. If it's blocked, start with the Gmail option — everything still works.

## Step 1 — Create the Sheet and add the script
1. In that Google account go to **sheets.new**. Name it **POC Quote Desk**.
2. **Extensions → Apps Script**. Delete the sample code, paste everything from `google-apps-script.gs` (in this `_build` folder). Click **Save**.
3. Go back to the Sheet and **reload the page**. A **POC Quotes** menu appears (top bar).
4. **POC Quotes → ① Setup (run once)**. Approve the permissions (Advanced → Go to project → Allow).
   This creates the tabs: Enquiries · Agents · Agent Quotes · Customers · Settings, plus the timers.

## Step 2 — Fill in the tabs
**Settings** — check each value. Most important: `OWNER_EMAIL`, default markups (`DEFAULT_MARKUP_SEA_PCT`, `DEFAULT_MARKUP_AIR_PCT`), `MIN_PROFIT`, `CURRENCY`, `SIGNATURE`, `QUOTE_TERMS`.

**Agents** — one row per agent:

| name | email | modes | regions | active |
|---|---|---|---|---|
| ABC Logistics | rates@abc.com | Sea, Air | All | ✓ |
| Kenya Partner | ops@kp.co.ke | Sea | East Africa, Kenya, Uganda | ✓ |
| Euro Air | quotes@euroair.de | Air | Europe | ✓ |

- `modes`: Sea, Air or both. `regions`: **All**, or words like *Africa, East Africa, West Africa, Southern Africa, Europe*, or country/port names.
- Only rows with **active** ticked are used.

**Customers** — only for customers with a special markup (everyone else gets the default):

| email | company | name | markup_pct | markup_fixed |
|---|---|---|---|---|
| buyer@trade.co | Ahmed Trading | Ahmed | 8 | 50 |

Price = agent rate × (1 + markup_pct%) + markup_fixed, never less than `MIN_PROFIT` above cost, rounded up to `ROUND_UP_TO`.

## Step 3 — Publish the web app
1. In Apps Script: **Deploy → New deployment → ⚙ → Web app**.
2. *Execute as:* **Me** · *Who has access:* **Anyone** → **Deploy** → copy the **Web app URL** (ends in `/exec`).
3. Paste it into `WEBAPP_URL` in the Settings tab.
4. Send the URL to Claude (or paste it into `assets/js/script.js` → `ENQUIRY_ENDPOINT`) so the website form sends enquiries here.

> If you change the script later: **Deploy → Manage deployments → ✏ → Version: New version → Deploy** (the URL stays the same).

## Step 4 — Test
1. Add **yourself** as an agent (your personal email, active ✓, regions All).
2. Submit a test enquiry on the website (or run `testEnquiry` in Apps Script).
3. You receive: *New enquiry* email + the *RFQ* email (as the agent). Reply to the RFQ from your personal email with "USD 1500 all in, 14 days".
4. Within 10 minutes: *Rate in* email → type `1500` in **buy_price** in Agent Quotes (if AI is off) → *Approve* email arrives.
5. Tap **Approve & send quote → Yes, send it**. Check the customer email. 🎉

## Daily use
- **Enquiries by phone/WhatsApp/email:** type them as a new row in Enquiries (leave `reference` empty), select the row → **POC Quotes → Send RFQ to agents**.
- **Agent sent a PDF/Excel?** Open it from the email link, type the total into `buy_price` (Agent Quotes). The price updates automatically.
- **Prefer a different agent?** Tick `use_this` on that row.
- **Change the price before sending:** edit `sell_price` (and `quote_notes`, e.g. "Includes THC Jebel Ali, excludes duties") in Enquiries, then tick **approve** — or use the Approve email.
- **Status column:** New → RFQ sent → Rates in → Ready to approve → Quoted → Customer replied → mark **Won** or **Lost** yourself.

## Optional — let AI read agent prices
Put an Anthropic API key in `AI_API_KEY` (console.anthropic.com → API keys, pay-as-you-go, a few rupees per email). The script then fills `buy_price`, currency, transit and validity from the agent's email text automatically. PDFs/Excel attachments are still read by you.
