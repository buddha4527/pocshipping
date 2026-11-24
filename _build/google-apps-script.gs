/**
 * POC Shipping — Quote Desk (Google Apps Script, bound to the Google Sheet)
 *
 * Flow:
 *   1. Website enquiry  -> saved in "Enquiries" with a reference (POC-YYMMDD-XXXX)
 *   2. RFQ emailed to matching agents (customer details hidden), ref in subject
 *   3. Agent replies picked up from Gmail every 10 min -> "Agent Quotes"
 *   4. Price = best agent rate + customer's markup  -> owner gets an Approve email
 *   5. Approve -> branded quote emailed to the customer
 *   6. Automatic follow-up if the customer hasn't replied
 *
 * First time: run setup() from the menu POC Quotes -> Setup (see _build/SETUP-ENQUIRIES.md).
 */

/* ------------------------------------------------------------------ sheets */

const SHEETS = {
  enquiries: {
    name: 'Enquiries',
    cols: ['reference', 'received_at', 'status', 'mode', 'shipment_type', 'origin', 'destination', 'cargo',
      'commodity', 'weight_kg', 'hazardous', 'service', 'ready_date', 'name', 'company', 'email', 'phone',
      'notes', 'agents_asked', 'best_agent', 'buy_price', 'currency', 'transit', 'markup_rule', 'sell_price',
      'quote_notes', 'approve', 'quoted_at', 'followup_sent', 'page']
  },
  agents: {
    name: 'Agents',
    cols: ['name', 'email', 'modes', 'regions', 'active', 'notes']
  },
  quotes: {
    name: 'Agent Quotes',
    cols: ['reference', 'received_at', 'agent', 'agent_email', 'buy_price', 'currency', 'transit', 'validity',
      'use_this', 'summary', 'attachments', 'email_link', 'message_id']
  },
  customers: {
    name: 'Customers',
    cols: ['email', 'company', 'name', 'markup_pct', 'markup_fixed', 'notes']
  },
  settings: { name: 'Settings', cols: ['key', 'value', 'help'] }
};

const STATUSES = ['New', 'RFQ sent', 'Rates in', 'Ready to approve', 'Quoted', 'Customer replied', 'Won', 'Lost'];

const DEFAULT_SETTINGS = [
  ['COMPANY_NAME', 'POC Shipping', 'Shown in emails'],
  ['OWNER_EMAIL', '', 'Who gets new-enquiry, new-rate and approval emails'],
  ['FROM_ALIAS', '', 'Optional: e.g. sales@pocshipping.com — must be added in Gmail as "Send mail as"'],
  ['CURRENCY', 'USD', 'Default currency if an agent does not state one'],
  ['DEFAULT_MARKUP_SEA_PCT', '10', 'Markup % for sea freight when the customer has no rule'],
  ['DEFAULT_MARKUP_AIR_PCT', '12', 'Markup % for air freight when the customer has no rule'],
  ['MIN_PROFIT', '100', 'Minimum profit per quote (same currency as the rate)'],
  ['ROUND_UP_TO', '5', 'Round the selling price up to this amount'],
  ['AUTO_SEND_RFQ', 'TRUE', 'TRUE = email agents automatically for website enquiries'],
  ['QUOTE_VALIDITY_DAYS', '7', 'Shown on the quote if the agent gives no validity'],
  ['FOLLOWUP_DAYS', '3', 'Send one follow-up if the customer has not replied after this many days'],
  ['WEBAPP_URL', '', 'Paste the Web app URL (ends in /exec) after deploying'],
  ['APPROVAL_KEY', '', 'Created automatically — keeps Approve links private'],
  ['AI_API_KEY', '', 'Optional: Anthropic API key to read prices from agent emails automatically'],
  ['AI_MODEL', 'claude-haiku-4-5', 'Model used for reading agent emails'],
  ['SIGNATURE', 'Best regards,\nPOC Shipping\nOffice 304, Al Murar, Dubai, UAE\nWhatsApp +91 94007 76671 · pocshipping.com', 'Email signature'],
  ['QUOTE_TERMS', 'Rates are subject to space and equipment availability at the time of booking. Duties, taxes and destination charges are excluded unless stated. Cargo insurance is not included unless requested.', 'Terms shown on every quote']
];

/* ------------------------------------------------------------------ menu & setup */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('POC Quotes')
    .addItem('① Setup (run once)', 'setup')
    .addSeparator()
    .addItem('Send RFQ to agents (selected enquiry)', 'menuSendRfq')
    .addItem('Recalculate price (selected enquiry)', 'menuRecalc')
    .addItem('Send quote to customer (selected enquiry)', 'menuSendQuote')
    .addSeparator()
    .addItem('Check agent emails now', 'checkReplies')
    .addItem('Send due follow-ups now', 'dailyRun')
    .addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());

  Object.keys(SHEETS).forEach(k => {
    const def = SHEETS[k];
    let sh = ss.getSheetByName(def.name);
    if (!sh) sh = ss.insertSheet(def.name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, def.cols.length).setValues([def.cols]).setFontWeight('bold').setBackground('#0A1A2F').setFontColor('#ffffff');
      sh.setFrozenRows(1);
    }
  });

  // Settings defaults (keeps existing values)
  const st = ss.getSheetByName(SHEETS.settings.name);
  const existing = st.getLastRow() > 1 ? st.getRange(2, 1, st.getLastRow() - 1, 1).getValues().map(r => r[0]) : [];
  DEFAULT_SETTINGS.forEach(row => { if (existing.indexOf(row[0]) < 0) st.appendRow(row); });
  if (!getSetting_('OWNER_EMAIL')) setSetting_('OWNER_EMAIL', Session.getEffectiveUser().getEmail());
  if (!getSetting_('APPROVAL_KEY')) setSetting_('APPROVAL_KEY', Utilities.getUuid().replace(/-/g, ''));
  st.setColumnWidth(1, 200); st.setColumnWidth(2, 320); st.setColumnWidth(3, 420);

  // Status dropdown + checkboxes
  const en = ss.getSheetByName(SHEETS.enquiries.name);
  const statusCol = col_(SHEETS.enquiries, 'status');
  en.getRange(2, statusCol, 999, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build());
  const ag = ss.getSheetByName(SHEETS.agents.name);
  if (ag.getLastRow() === 1) {
    appendRow_(SHEETS.agents, { name: 'Example Agent (replace me)', email: 'agent@example.com', modes: 'Sea, Air', regions: 'All', active: false,
      notes: 'Tick "active" to use. Regions: All, or keywords like Africa, East Africa, Kenya, Mombasa, Europe' });
  }

  // Triggers (remove old ones first)
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('checkReplies').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('dailyRun').timeBased().everyDays(1).atHour(10).create();
  ScriptApp.newTrigger('onEditInstalled').forSpreadsheet(ss).onEdit().create();

  const sheet1 = ss.getSheetByName('Sheet1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet1);

  ss.toast('Setup done. Next: add your agents in the Agents tab and deploy the web app.', 'POC Quotes', 10);
}

/* ------------------------------------------------------------------ 1. website enquiry */

function doPost(e) {
  const p = (e && e.parameter) || {};
  if (p.website) return json_({ ok: true }); // spam trap
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ref = p.reference && /^POC-\d{6}-[A-Z0-9]{4}$/.test(p.reference) ? p.reference : makeRef_();
    const row = {
      reference: ref,
      received_at: new Date(),
      status: 'New',
      mode: p.mode || 'Sea freight',
      shipment_type: p.mode === 'Air freight' ? 'Air' : (p.shipment_type || ''),
      origin: p.origin, destination: p.destination,
      cargo: cargoText_(p),
      commodity: p.commodity, weight_kg: p.weight_kg, hazardous: p.hazardous, service: p.service,
      ready_date: p.ready_date, name: p.name, company: p.company, email: p.email, phone: p.phone,
      notes: p.notes, page: p.page
    };
    appendRow_(SHEETS.enquiries, row);
    notifyOwnerNewEnquiry_(row);
    if (String(getSetting_('AUTO_SEND_RFQ')).toUpperCase() === 'TRUE') sendRfq(ref);
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

function cargoText_(p) {
  if (p.mode === 'Air freight') {
    return `${p.pieces || '?'} pcs` + (p.dimensions ? `, ${p.dimensions} cm` : '') + (p.weight_kg ? `, ${p.weight_kg} kg` : '');
  }
  if (p.shipment_type === 'LCL') return `LCL ${p.packages || '?'} pkgs, ${p.volume_cbm || '?'} CBM` + (p.weight_kg ? `, ${p.weight_kg} kg` : '');
  return `${p.container_qty || 1} x ${p.container_type || 'container'}` + (p.weight_kg ? `, ${p.weight_kg} kg` : '');
}

/* ------------------------------------------------------------------ 2. RFQ to agents */

function sendRfq(ref) {
  const enq = findRow_(SHEETS.enquiries, 'reference', ref);
  if (!enq) throw new Error('Enquiry not found: ' + ref);
  const d = enq.data;
  const isAir = /air/i.test(d.mode);
  const agents = readAll_(SHEETS.agents).filter(a => {
    if (a.data.active !== true || !a.data.email) return false;
    const modes = String(a.data.modes || 'Sea, Air').toLowerCase();
    if (isAir ? modes.indexOf('air') < 0 : modes.indexOf('sea') < 0) return false;
    const regions = String(a.data.regions || 'All').toLowerCase().split(',').map(s => s.trim()).filter(String);
    if (!regions.length || regions.indexOf('all') >= 0) return true;
    const dest = String(d.destination || '').toLowerCase() + ' ' + regionOf_(d.destination);
    return regions.some(r => dest.indexOf(r) >= 0);
  });
  if (!agents.length) {
    notifyOwner_(`No matching agent for ${ref}`, `No active agent matches ${d.mode} to ${d.destination}. Add or update agents in the Agents tab, then use POC Quotes → Send RFQ.`);
    return 0;
  }
  const subject = `RFQ [${ref}] ${isAir ? 'Air' : d.shipment_type || 'Sea'}: ${d.origin} → ${d.destination} | ${d.cargo}`;
  const body = [
    'Dear partner,', '',
    `Please quote your best rate for the shipment below (ref ${ref}):`, '',
    `Mode: ${d.mode}${isAir ? '' : ' — ' + (d.shipment_type || '')}`,
    `From: ${d.origin}`,
    `To: ${d.destination}`,
    `Cargo: ${d.cargo}`,
    `Commodity: ${d.commodity || '-'}`,
    `Total weight: ${d.weight_kg ? d.weight_kg + ' kg' : '-'}`,
    `Hazardous: ${d.hazardous || '-'}`,
    `Service: ${d.service || '-'}`,
    `Cargo ready: ${d.ready_date ? fmtDate_(d.ready_date) : '-'}`,
    d.notes ? `Notes: ${d.notes}` : '', '',
    'Please include: all-in total, currency, what is included/excluded, transit time and validity.',
    `Kindly keep [${ref}] in the subject when replying.`, '',
    getSetting_('SIGNATURE')
  ].filter(l => l !== null).join('\n');
  agents.forEach(a => sendMail_(a.data.email, subject, body));
  setValues_(SHEETS.enquiries, enq.row, { status: 'RFQ sent', agents_asked: agents.map(a => a.data.name).join(', ') });
  return agents.length;
}

function regionOf_(dest) {
  const d = String(dest || '').toLowerCase();
  const map = {
    'east africa africa': ['kenya', 'mombasa', 'nairobi', 'tanzania', 'dar es salaam', 'uganda', 'kampala', 'entebbe', 'rwanda', 'djibouti', 'ethiopia', 'addis', 'somalia', 'berbera', 'mogadishu', 'sudan'],
    'west africa africa': ['nigeria', 'lagos', 'ghana', 'tema', 'accra', 'togo', 'lome', 'lomé', 'ivory', "côte d'ivoire", 'abidjan', 'benin', 'cotonou', 'senegal', 'dakar', 'cameroon', 'douala'],
    'southern africa africa': ['south africa', 'durban', 'johannesburg', 'cape town', 'mozambique', 'maputo', 'beira', 'zambia', 'lusaka', 'zimbabwe', 'harare', 'namibia', 'walvis', 'angola', 'luanda'],
    'europe': ['netherlands', 'rotterdam', 'amsterdam', 'germany', 'hamburg', 'frankfurt', 'belgium', 'antwerp', 'uk', 'united kingdom', 'felixstowe', 'london', 'france', 'paris', 'le havre', 'italy', 'genoa', 'spain', 'barcelona', 'valencia', 'poland']
  };
  return Object.keys(map).filter(k => map[k].some(w => d.indexOf(w) >= 0)).join(' ');
}

/* ------------------------------------------------------------------ 3. agent replies */

function checkReplies() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const seen = new Set(readAll_(SHEETS.quotes).map(r => String(r.data.message_id)));
    const agents = readAll_(SHEETS.agents);
    const agentByEmail = {};
    agents.forEach(a => { if (a.data.email) agentByEmail[String(a.data.email).toLowerCase().trim()] = a.data.name; });
    const myAddresses = [Session.getEffectiveUser().getEmail(), getSetting_('FROM_ALIAS')].concat(GmailApp.getAliases())
      .filter(String).map(s => s.toLowerCase());

    const threads = GmailApp.search('subject:POC newer_than:21d', 0, 100);
    threads.forEach(t => {
      t.getMessages().forEach(m => {
        const id = m.getId();
        if (seen.has(id)) return;
        const match = /\[(POC-\d{6}-[A-Z0-9]{4})\]/.exec(m.getSubject());
        if (!match) return;
        const ref = match[1];
        const from = emailOnly_(m.getFrom());
        if (myAddresses.indexOf(from) >= 0) return; // our own message
        const enq = findRow_(SHEETS.enquiries, 'reference', ref);
        if (!enq) return;

        if (agentByEmail[from]) {
          handleAgentReply_(ref, enq, agentByEmail[from], from, m);
        } else if (from === String(enq.data.email || '').toLowerCase()) {
          appendRow_(SHEETS.quotes, { reference: ref, received_at: m.getDate(), agent: '(customer reply)', agent_email: from,
            summary: cleanBody_(m.getPlainBody()).slice(0, 500), email_link: mailLink_(id), message_id: id });
          if (enq.data.status === 'Quoted') setValues_(SHEETS.enquiries, enq.row, { status: 'Customer replied' });
          notifyOwner_(`Customer replied: ${ref} (${enq.data.name || from})`,
            `${enq.data.name || from} replied about ${ref}:\n\n${cleanBody_(m.getPlainBody()).slice(0, 1500)}\n\nOpen in Gmail: ${mailLink_(id)}`);
        }
        seen.add(id);
      });
    });
  } finally {
    lock.releaseLock();
  }
}

function handleAgentReply_(ref, enq, agentName, agentEmail, m) {
  const text = cleanBody_(m.getPlainBody());
  const atts = m.getAttachments().map(a => a.getName()).join(', ');
  let ai = {};
  if (getSetting_('AI_API_KEY')) {
    try { ai = aiExtract_(text, enq.data) || {}; } catch (err) { ai = { summary: 'AI read failed: ' + err.message }; }
  }
  appendRow_(SHEETS.quotes, {
    reference: ref, received_at: m.getDate(), agent: agentName, agent_email: agentEmail,
    buy_price: ai.total_price || '', currency: ai.currency || '', transit: ai.transit_time || '', validity: ai.validity || '',
    use_this: false, summary: ai.summary || text.slice(0, 500), attachments: atts,
    email_link: mailLink_(m.getId()), message_id: m.getId()
  });
  if (['New', 'RFQ sent'].indexOf(enq.data.status) >= 0) setValues_(SHEETS.enquiries, enq.row, { status: 'Rates in' });
  const priced = recalc(ref);
  const lines = [
    `New rate from ${agentName} for ${ref}`,
    `${enq.data.mode}: ${enq.data.origin} → ${enq.data.destination} | ${enq.data.cargo}`, '',
    ai.total_price ? `Agent rate: ${ai.currency || ''} ${ai.total_price}  (transit ${ai.transit_time || '?'}, valid ${ai.validity || '?'})` :
      'Price not read automatically — please type it in the "buy_price" column of the Agent Quotes tab.',
    atts ? `Attachments: ${atts}` : '', '',
    text.slice(0, 1200), '',
    `Open in Gmail: ${mailLink_(m.getId())}`,
    `Open sheet: ${sheetUrl_()}`
  ];
  notifyOwner_(`Rate in: ${ref} from ${agentName}`, lines.join('\n'));
  if (priced) sendApprovalRequest(ref);
}

function aiExtract_(text, enq) {
  const prompt = `You read freight agent emails. Extract the quoted rate for this shipment: ${enq.mode}, ${enq.origin} to ${enq.destination}, ${enq.cargo}.
Return ONLY JSON: {"total_price": number or null (all-in total the agent charges us), "currency": "USD"|"AED"|"EUR"|..., "transit_time": string, "validity": string, "summary": "one-line summary incl. what is included/excluded"}.
If several options are given, use the cheapest complete option and mention the others in summary.

Email:
${text.slice(0, 6000)}`;
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': getSetting_('AI_API_KEY'), 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({ model: getSetting_('AI_MODEL') || 'claude-haiku-4-5', max_tokens: 400, messages: [{ role: 'user', content: prompt }] })
  });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  const out = JSON.parse(res.getContentText()).content[0].text;
  const j = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1);
  return JSON.parse(j);
}

/* ------------------------------------------------------------------ 4. pricing */

/** Picks the chosen (use_this) or cheapest agent rate, applies the customer's markup. Returns true if priced. */
function recalc(ref) {
  const enq = findRow_(SHEETS.enquiries, 'reference', ref);
  if (!enq) return false;
  const rates = readAll_(SHEETS.quotes).filter(r => r.data.reference === ref && num_(r.data.buy_price) > 0);
  if (!rates.length) return false;
  const chosen = rates.filter(r => r.data.use_this === true);
  const best = (chosen.length ? chosen : rates).sort((a, b) => num_(a.data.buy_price) - num_(b.data.buy_price))[0].data;

  const buy = num_(best.buy_price);
  const rule = markupFor_(enq.data);
  let sell = buy * (1 + rule.pct / 100) + rule.fixed;
  const minProfit = num_(getSetting_('MIN_PROFIT'));
  if (sell - buy < minProfit) sell = buy + minProfit;
  const step = num_(getSetting_('ROUND_UP_TO')) || 1;
  sell = Math.ceil(sell / step) * step;

  setValues_(SHEETS.enquiries, enq.row, {
    best_agent: best.agent, buy_price: buy, currency: best.currency || getSetting_('CURRENCY'), transit: best.transit,
    markup_rule: rule.label, sell_price: sell,
    status: ['Quoted', 'Customer replied', 'Won', 'Lost'].indexOf(enq.data.status) >= 0 ? enq.data.status : 'Ready to approve'
  });
  return true;
}

function markupFor_(e) {
  const email = String(e.email || '').toLowerCase().trim();
  const company = String(e.company || '').toLowerCase().trim();
  const c = readAll_(SHEETS.customers).map(r => r.data).find(r =>
    (r.email && String(r.email).toLowerCase().trim() === email) ||
    (company && r.company && String(r.company).toLowerCase().trim() === company));
  if (c && (c.markup_pct !== '' || c.markup_fixed !== '')) {
    const pct = num_(c.markup_pct), fixed = num_(c.markup_fixed);
    return { pct, fixed, label: `${c.company || c.email}: ${pct}%` + (fixed ? ` + ${fixed}` : '') };
  }
  const pct = num_(getSetting_(/air/i.test(e.mode) ? 'DEFAULT_MARKUP_AIR_PCT' : 'DEFAULT_MARKUP_SEA_PCT'));
  return { pct, fixed: 0, label: `Default ${pct}%` };
}

/* ------------------------------------------------------------------ 5. approval & quote */

function sendApprovalRequest(ref) {
  const enq = findRow_(SHEETS.enquiries, 'reference', ref);
  if (!enq || enq.data.quoted_at) return;
  const d = enq.data;
  const url = getSetting_('WEBAPP_URL') || ScriptApp.getService().getUrl();
  const link = `${url}?a=approve&ref=${encodeURIComponent(ref)}&k=${getSetting_('APPROVAL_KEY')}`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px">
      <h2 style="color:#0A1A2F;margin:0 0 6px">Ready to approve: ${ref}</h2>
      <p style="color:#555;margin:0 0 14px">${esc_(d.mode)}: ${esc_(d.origin)} → ${esc_(d.destination)}<br>${esc_(d.cargo)} · ${esc_(d.commodity || '')}</p>
      <table style="border-collapse:collapse;width:100%;font-size:14px">
        <tr><td style="padding:6px 0;color:#555">Customer</td><td><b>${esc_(d.name || '')}</b> ${esc_(d.company ? '(' + d.company + ')' : '')}</td></tr>
        <tr><td style="padding:6px 0;color:#555">Best rate</td><td>${esc_(d.currency)} ${d.buy_price} — ${esc_(d.best_agent)}</td></tr>
        <tr><td style="padding:6px 0;color:#555">Markup</td><td>${esc_(d.markup_rule)}</td></tr>
        <tr><td style="padding:6px 0;color:#555">Selling price</td><td style="font-size:18px;color:#FF7A00"><b>${esc_(d.currency)} ${d.sell_price}</b></td></tr>
        <tr><td style="padding:6px 0;color:#555">Profit</td><td>${esc_(d.currency)} ${round2_(num_(d.sell_price) - num_(d.buy_price))}</td></tr>
      </table>
      <p style="margin:20px 0">
        <a href="${link}" style="background:#FF7A00;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Approve &amp; send quote</a>
        &nbsp; <a href="${sheetUrl_()}" style="color:#0A1A2F">Edit price in sheet</a>
      </p>
      <p style="color:#888;font-size:12px">To change the price, edit "sell_price" (and "quote_notes") in the Enquiries tab, then tick "approve".</p>
    </div>`;
  sendMail_(ownerEmail_(), `Approve quote ${ref}: ${d.currency} ${d.sell_price} for ${d.name || d.email}`, 'Open this email in HTML view.', html, true);
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const ok = p.ref && p.k && p.k === getSetting_('APPROVAL_KEY');
  const page = inner => HtmlService.createHtmlOutput(`<meta name="viewport" content="width=device-width,initial-scale=1"><div style="font-family:Arial;padding:32px 20px;max-width:520px;margin:auto;text-align:center">${inner}<p style="margin-top:24px"><a href="${sheetUrl_()}" target="_top">Open the sheet</a></p></div>`).setTitle('POC Quotes');
  if (ok && p.a === 'approve') {
    const enq = findRow_(SHEETS.enquiries, 'reference', p.ref);
    if (!enq) return page('<h2>Enquiry not found</h2>');
    const d = enq.data;
    if (d.quoted_at) return page(`<h2>Already sent</h2><p>${esc_(p.ref)} was quoted on ${esc_(fmtDate_(d.quoted_at))}.</p>`);
    const url = (getSetting_('WEBAPP_URL') || ScriptApp.getService().getUrl()) + `?a=send&ref=${encodeURIComponent(p.ref)}&k=${p.k}`;
    return page(`<h2>Send quote ${esc_(p.ref)}?</h2><p>${esc_(d.origin)} → ${esc_(d.destination)}<br>${esc_(d.cargo)}</p>
      <p style="font-size:22px;color:#FF7A00"><b>${esc_(d.currency)} ${esc_(d.sell_price)}</b></p><p>to ${esc_(d.name || '')} &lt;${esc_(d.email)}&gt;</p>
      <p><a href="${url}" target="_top" style="display:inline-block;background:#FF7A00;color:#fff;padding:14px 26px;border-radius:8px;text-decoration:none;font-weight:bold">Yes, send it</a></p>`);
  }
  if (ok && p.a === 'send') {
    return page(`<h2>${esc_(sendQuote(p.ref))}</h2>`);
  }
  return HtmlService.createHtmlOutput('POC Shipping quote desk is running.');
}

function sendQuote(ref) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const enq = findRow_(SHEETS.enquiries, 'reference', ref);
    if (!enq) return 'Enquiry not found: ' + ref;
    const d = enq.data;
    if (d.quoted_at) return `Quote ${ref} was already sent on ${fmtDate_(d.quoted_at)}.`;
    if (!d.email) return `No customer email for ${ref}.`;
    if (!(num_(d.sell_price) > 0)) return `No selling price set for ${ref}.`;

    const co = getSetting_('COMPANY_NAME');
    const validity = `${getSetting_('QUOTE_VALIDITY_DAYS')} days`;
    const rows = [
      ['Reference', ref], ['Mode', d.mode + (d.shipment_type && d.shipment_type !== 'Air' ? ' — ' + d.shipment_type : '')],
      ['From', d.origin], ['To', d.destination], ['Cargo', d.cargo], ['Commodity', d.commodity],
      ['Service', d.service], ['Estimated transit', d.transit || 'Confirmed at booking'], ['Valid for', validity]
    ].filter(r => r[1]);
    const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;color:#1b2533">
      <div style="background:#0A1A2F;color:#fff;padding:18px 22px;border-radius:10px 10px 0 0">
        <b style="font-size:18px">${esc_(co)}</b><br><span style="color:#9fb2c9;font-size:13px">Sea &amp; air freight from the UAE</span>
      </div>
      <div style="border:1px solid #e3e8ef;border-top:0;padding:22px;border-radius:0 0 10px 10px">
        <p>Dear ${esc_(d.name || 'Sir/Madam')},</p>
        <p>Thank you for your enquiry. Please find our quotation below.</p>
        <table style="border-collapse:collapse;width:100%;font-size:14px;margin:12px 0">
          ${rows.map(r => `<tr><td style="padding:7px 0;border-bottom:1px solid #eef1f5;color:#5b6878;width:40%">${esc_(r[0])}</td><td style="padding:7px 0;border-bottom:1px solid #eef1f5">${esc_(r[1])}</td></tr>`).join('')}
          <tr><td style="padding:12px 0;color:#5b6878">Total price</td><td style="padding:12px 0;font-size:20px;color:#FF7A00"><b>${esc_(d.currency)} ${Number(d.sell_price).toLocaleString('en-US')}</b></td></tr>
        </table>
        ${d.quote_notes ? `<p><b>Notes:</b> ${esc_(d.quote_notes).replace(/\n/g, '<br>')}</p>` : ''}
        <p style="font-size:12px;color:#5b6878">${esc_(getSetting_('QUOTE_TERMS'))}</p>
        <p>To book, simply reply to this email or message us on WhatsApp. We'll be happy to help.</p>
        <p style="white-space:pre-line">${esc_(getSetting_('SIGNATURE'))}</p>
      </div>
    </div>`;
    const subject = `Your ${/air/i.test(d.mode) ? 'air freight' : 'shipping'} quote [${ref}]: ${d.origin} → ${d.destination}`;
    sendMail_(d.email, subject, `Quotation ${ref}: ${d.currency} ${d.sell_price}. Please view this email in HTML.`, html);
    setValues_(SHEETS.enquiries, enq.row, { status: 'Quoted', quoted_at: new Date(), approve: true });
    return `Quote ${ref} sent to ${d.email} ✓`;
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ 6. follow-ups & digest */

function dailyRun() {
  const days = num_(getSetting_('FOLLOWUP_DAYS')) || 3;
  const now = new Date();
  const all = readAll_(SHEETS.enquiries);
  all.forEach(r => {
    const d = r.data;
    if (d.status !== 'Quoted' || !d.quoted_at || d.followup_sent || !d.email) return;
    if ((now - new Date(d.quoted_at)) / 86400000 < days) return;
    const threads = GmailApp.search(`subject:"[${d.reference}]" to:${d.email}`, 0, 1);
    const msg = `Dear ${d.name || 'Sir/Madam'},\n\nJust following up on our quotation ${d.reference} (${d.origin} → ${d.destination}). ` +
      `Would you like us to go ahead with the booking, or can we help with anything else?\n\n${getSetting_('SIGNATURE')}`;
    if (threads.length) threads[0].reply(msg, aliasOpts_());
    else sendMail_(d.email, `Following up: quote [${d.reference}]`, msg);
    setValues_(SHEETS.enquiries, r.row, { followup_sent: new Date() });
  });

  // Morning digest for the owner
  const count = s => all.filter(r => r.data.status === s).length;
  const waiting = all.filter(r => r.data.status === 'Ready to approve').map(r => `• ${r.data.reference} ${r.data.destination} — ${r.data.currency} ${r.data.sell_price}`);
  if (all.length) {
    notifyOwner_('POC Quotes — daily summary',
      `New: ${count('New')} · Waiting for agents: ${count('RFQ sent')} · Rates in: ${count('Rates in')} · Ready to approve: ${count('Ready to approve')} · ` +
      `Quoted: ${count('Quoted')} · Customer replied: ${count('Customer replied')} · Won: ${count('Won')}\n\n` +
      (waiting.length ? 'Ready to approve:\n' + waiting.join('\n') + '\n\n' : '') + sheetUrl_());
  }
}

/* ------------------------------------------------------------------ sheet edits & menu actions */

function onEditInstalled(e) {
  const sh = e.range.getSheet();
  const name = sh.getName();
  const row = e.range.getRow();
  if (row < 2) return;
  if (name === SHEETS.quotes.name) {
    const c = e.range.getColumn();
    if (c === col_(SHEETS.quotes, 'buy_price') || c === col_(SHEETS.quotes, 'use_this')) {
      const ref = sh.getRange(row, col_(SHEETS.quotes, 'reference')).getValue();
      const enq = findRow_(SHEETS.enquiries, 'reference', ref);
      const wasPriced = enq && num_(enq.data.sell_price) > 0;
      if (ref && recalc(ref) && !wasPriced) sendApprovalRequest(ref);
    }
  }
  if (name === SHEETS.enquiries.name && e.range.getColumn() === col_(SHEETS.enquiries, 'approve') && e.value === 'TRUE') {
    const ref = sh.getRange(row, col_(SHEETS.enquiries, 'reference')).getValue();
    if (ref) SpreadsheetApp.getActive().toast(sendQuote(ref), 'POC Quotes', 8);
  }
}

function selectedRef_() {
  const sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== SHEETS.enquiries.name) throw new Error('Select a row in the Enquiries tab first.');
  const row = sh.getActiveRange().getRow();
  if (row < 2) throw new Error('Select an enquiry row.');
  let ref = sh.getRange(row, col_(SHEETS.enquiries, 'reference')).getValue();
  if (!ref) { // enquiry typed in by hand (phone / email)
    ref = makeRef_();
    setValues_(SHEETS.enquiries, row, { reference: ref, received_at: new Date(), status: 'New' });
  }
  return ref;
}

function menuSendRfq() { const ref = selectedRef_(); const n = sendRfq(ref); SpreadsheetApp.getActive().toast(`RFQ ${ref} sent to ${n} agent(s).`, 'POC Quotes'); }
function menuRecalc() { const ref = selectedRef_(); SpreadsheetApp.getActive().toast(recalc(ref) ? 'Price updated.' : 'No agent rate with a buy_price yet.', 'POC Quotes'); }
function menuSendQuote() { const ref = selectedRef_(); SpreadsheetApp.getActive().toast(sendQuote(ref), 'POC Quotes', 8); }

/* ------------------------------------------------------------------ helpers */

function ss_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}
function sheet_(def) { return ss_().getSheetByName(def.name); }
function col_(def, key) { const i = def.cols.indexOf(key); if (i < 0) throw new Error('No column ' + key); return i + 1; }

function readAll_(def) {
  const sh = sheet_(def);
  if (!sh || sh.getLastRow() < 2) return [];
  const header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  return sh.getRange(2, 1, sh.getLastRow() - 1, header.length).getValues().map((v, i) => {
    const data = {};
    header.forEach((h, j) => { data[h] = v[j]; });
    return { row: i + 2, data };
  }).filter(r => Object.keys(r.data).some(k => r.data[k] !== '' && r.data[k] !== false));
}

function findRow_(def, key, value) { return readAll_(def).find(r => String(r.data[key]) === String(value)) || null; }

const CHECKBOX_COLS = ['approve', 'use_this', 'active'];
function appendRow_(def, obj) {
  const sh = sheet_(def);
  const header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(header.map(h => (obj[h] === undefined || obj[h] === null) ? (CHECKBOX_COLS.indexOf(h) >= 0 ? false : '') : obj[h]));
  const row = sh.getLastRow();
  header.forEach((h, i) => { if (CHECKBOX_COLS.indexOf(h) >= 0) sh.getRange(row, i + 1).insertCheckboxes(); });
}

function setValues_(def, row, obj) {
  const sh = sheet_(def);
  const header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(obj).forEach(k => {
    const c = header.indexOf(k);
    if (c >= 0) sh.getRange(row, c + 1).setValue(obj[k]);
  });
}

let SETTINGS_CACHE = null;
function getSetting_(key) {
  if (!SETTINGS_CACHE) {
    SETTINGS_CACHE = {};
    const sh = sheet_(SHEETS.settings);
    if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => { SETTINGS_CACHE[r[0]] = r[1]; });
  }
  const v = SETTINGS_CACHE[key];
  return v === undefined || v === null ? '' : v;
}
function setSetting_(key, value) {
  const sh = sheet_(SHEETS.settings);
  const keys = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues().map(r => r[0]);
  const i = keys.indexOf(key);
  if (i >= 0) sh.getRange(i + 2, 2).setValue(value); else sh.appendRow([key, value, '']);
  SETTINGS_CACHE = null;
}

function ownerEmail_() { return getSetting_('OWNER_EMAIL') || Session.getEffectiveUser().getEmail(); }

function aliasOpts_() {
  const opts = { name: getSetting_('COMPANY_NAME') || 'POC Shipping' };
  const alias = String(getSetting_('FROM_ALIAS') || '').trim();
  if (alias && GmailApp.getAliases().map(a => a.toLowerCase()).indexOf(alias.toLowerCase()) >= 0) { opts.from = alias; opts.replyTo = alias; }
  return opts;
}

function sendMail_(to, subject, body, html, internal) {
  const opts = internal ? { name: 'POC Quotes' } : aliasOpts_();
  if (html) opts.htmlBody = html;
  GmailApp.sendEmail(to, subject, body, opts);
}

function notifyOwner_(subject, body) { sendMail_(ownerEmail_(), subject, body + '\n', null, true); }

function notifyOwnerNewEnquiry_(r) {
  notifyOwner_(`New enquiry ${r.reference}: ${r.mode} ${r.origin} → ${r.destination}`,
    [`${r.mode}${r.shipment_type && r.shipment_type !== 'Air' ? ' (' + r.shipment_type + ')' : ''}: ${r.origin} → ${r.destination}`,
      `Cargo: ${r.cargo} · ${r.commodity || ''}`, `Ready: ${r.ready_date || '-'} · Service: ${r.service || '-'} · DG: ${r.hazardous || '-'}`, '',
      `Customer: ${r.name || ''} ${r.company ? '(' + r.company + ')' : ''}`, `Email: ${r.email || ''} · Phone: ${r.phone || ''}`,
      r.notes ? `Notes: ${r.notes}` : '', '', sheetUrl_()].join('\n'));
}

function makeRef_() {
  const d = new Date();
  const tz = Session.getScriptTimeZone();
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 4; i++) rand += chars.charAt(Math.floor(Math.random() * chars.length));
  return `POC-${Utilities.formatDate(d, tz, 'yyMMdd')}-${rand}`;
}

function cleanBody_(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (const l of lines) {
    if (/^On .+wrote:\s*$/.test(l) || /^-{2,}\s*Original Message/i.test(l) || /^From:\s/.test(l) || /^>/.test(l)) break;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function emailOnly_(from) { const m = /<([^>]+)>/.exec(from); return (m ? m[1] : from).toLowerCase().trim(); }
function mailLink_(id) { return `https://mail.google.com/mail/u/0/#all/${id}`; }
function sheetUrl_() { return ss_().getUrl(); }
function num_(v) { const n = parseFloat(String(v === undefined ? '' : v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n; }
function round2_(n) { return Math.round(n * 100) / 100; }
function fmtDate_(d) { try { return Utilities.formatDate(new Date(d), Session.getScriptTimeZone(), 'dd MMM yyyy'); } catch (e) { return String(d); } }
function esc_(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ------------------------------------------------------------------ test */

/** Run from the editor: creates a test enquiry (RFQ goes to active agents — make yourself an agent to test). */
function testEnquiry() {
  doPost({ parameter: {
    mode: 'Sea freight', shipment_type: 'FCL', origin: 'Jebel Ali, UAE', destination: 'Mombasa, Kenya',
    container_type: '40ft High Cube', container_qty: '1', commodity: 'Ceramic tiles', weight_kg: '24000',
    hazardous: 'No', service: 'Port / airport to port / airport', name: 'Test Customer',
    email: ownerEmail_(), phone: '+971000000', page: '/test'
  }});
}
