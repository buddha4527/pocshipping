# POC Desk — switch-on steps (free test)

Time: about 15 minutes. Cost: nothing. Uses your existing Gmail.

## 1. Make the Sheet
1. Signed in to your Gmail on a laptop, open **sheets.new**.
2. Name it **POC Desk**.

## 2. Paste the program
1. In the Sheet: **Extensions → Apps Script**.
2. Delete everything in the editor. Paste the whole of `poc-desk.gs`. Click **Save** (disk icon).
3. In the function dropdown at the top choose **setup** → **Run**.
4. Google asks for permission: **Review permissions** → your account → **Advanced** → **Go to POC Desk (unsafe)** → **Allow**.
   ("Unsafe" only means it is your own program, not one Google has reviewed.)
5. Back in the Sheet you now have tabs: Enquiries, Agents, Customers, Settings.

## 3. Publish the app
1. In Apps Script: **Deploy → New deployment** → gear icon → **Web app**.
2. Execute as: **Me**. Who has access: **Anyone**.
3. **Deploy** → copy the **Web app URL** (ends in `/exec`). Send it to Claude.

## 4. Try it
1. In Apps Script choose **testEnquiry** → **Run**. An alert email arrives at sales@ and your Gmail.
2. Tap **Open card** in the email → POC Desk opens with the test card.
3. Tap **✅ Send to agent** twice (the second tap confirms). The request goes to the test agent (sales@pocshipping.com).
4. In Zoho (sales@), reply to that email like an agent: "USD 1,850 all in, 14 days, valid till 20 Dec".
5. Within 10 minutes (or tap **Check now** on the card) the card moves to **Rate in** with 1850 filled. Check the price → **✅ Send quote** twice.
6. The test customer (your Gmail) receives the branded quote.

## 5. On your uncle's iPhone
Open the **Open card** link from an alert in Safari → Share → **Add to Home Screen**.

## Settings (Sheet → Settings tab)
- `MARKUP_SEA_PCT` 10 · `MARKUP_AIR_PCT` 12 · `MIN_PROFIT_USD` 50
- `ALERT_EMAILS` sales@pocshipping.com + your Gmail
- Agents tab: set Ashok's `active` to **yes** (and the test agent to **no**) when going live.
- Customers tab: a special markup % per customer email or company.

## If you change the code later
Deploy → **Manage deployments** → pencil → Version: **New version** → Deploy (the link stays the same).
