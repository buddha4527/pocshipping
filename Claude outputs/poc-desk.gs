/**
 * POC DESK — enquiries → agent → quote, with two approval taps.
 * Runs free inside a Google account (Google Sheet + this script).
 *
 *  Website form ──► New card ──[Tap 1: Send to agent]──► email to agent
 *  Agent replies ──► Rate card ──[Tap 2: Send quote]──► branded quote to customer
 *
 * Setup: see _build/SETUP-POC-DESK.md. Paste this whole file into Extensions → Apps Script,
 * run setup(), then Deploy → Web app (Execute as: Me, Access: Anyone).
 */

/* ============================================================ CONFIG */

const TABS = {
  enq: { name: 'Enquiries', cols: ['reference', 'received_at', 'status', 'source', 'mode', 'shipment_type', 'origin', 'destination', 'cargo', 'commodity', 'weight_kg', 'hazardous', 'service', 'ready_date', 'name', 'company', 'email', 'phone', 'notes', 'agent_email', 'sent_to_agent_at', 'agent_reply', 'agent_reply_at', 'agent_reply_link', 'customer_reply_at', 'buy_price', 'currency', 'transit', 'validity', 'markup_pct', 'sell_price', 'quote_notes', 'quoted_at', 'followup_sent', 'closed_at', 'page'] },
  agents: { name: 'Agents', cols: ['name', 'email', 'modes', 'active', 'notes'] },
  customers: { name: 'Customers', cols: ['email', 'company', 'markup_pct', 'notes'] },
  settings: { name: 'Settings', cols: ['key', 'value', 'help'] }
};

const DEFAULTS = [
  ['COMPANY_NAME', 'POC Shipping', 'Shown in emails'],
  ['ALERT_EMAILS', 'sales@pocshipping.com', 'Who gets "new card" alerts (comma separated)'],
  ['MARKUP_SEA_PCT', '10', 'Default markup % for sea freight'],
  ['MARKUP_AIR_PCT', '12', 'Default markup % for air freight'],
  ['MIN_PROFIT_USD', '50', 'Minimum profit per quote, in USD (converted for AED)'],
  ['USD_TO_AED', '3.6725', 'Exchange rate used for the AED minimum'],
  ['ROUND_UP_TO', '5', 'Round the selling price up to this'],
  ['QUOTE_VALIDITY_DAYS', '7', 'Shown on the quote when the agent gives no validity'],
  ['FOLLOWUP_DAYS', '3', 'One polite follow-up if the customer has not replied'],
  ['QUOTE_TERMS', 'Rates are subject to space and equipment availability at the time of booking. Duties, taxes and destination charges are excluded unless stated. Cargo insurance is not included unless requested.', 'Printed on every quote'],
  ['SIGNATURE', 'Best regards,\nPOC Shipping & Transport Co. LLC\nOffice 304, Al Amna Complex, Deira, Dubai\nWhatsApp +91 94007 76671 · sales@pocshipping.com · pocshipping.com', 'Email signature'],
  ['LOGO_URL', 'https://pocshipping.com/assets/brand/poc-icon-512.png', 'Logo shown in emails'],
  ['APP_KEY', '', 'Created automatically — keeps the app link private'],
  ['APP_URL', '', 'Filled automatically after deploying']
];

const OPEN = ['New', 'Sent to agent', 'Rate in', 'Quoted'];

/* ============================================================ SETUP */

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  Object.keys(TABS).forEach(k => {
    const t = TABS[k];
    let sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, t.cols.length).setValues([t.cols]).setFontWeight('bold').setBackground('#0A1A2F').setFontColor('#FFFFFF');
      sh.setFrozenRows(1);
    }
  });
  const st = sheet_(TABS.settings);
  const have = st.getLastRow() > 1 ? st.getRange(2, 1, st.getLastRow() - 1, 1).getValues().map(r => r[0]) : [];
  DEFAULTS.forEach(r => { if (have.indexOf(r[0]) < 0) st.appendRow(r); });
  const me = Session.getEffectiveUser().getEmail();
  if (me && String(cfg_('ALERT_EMAILS')).indexOf(me) < 0) setCfg_('ALERT_EMAILS', cfg_('ALERT_EMAILS') + ', ' + me);
  if (!cfg_('APP_KEY')) setCfg_('APP_KEY', Utilities.getUuid().replace(/-/g, '').slice(0, 20));
  st.setColumnWidth(1, 190); st.setColumnWidth(2, 360);

  const ag = sheet_(TABS.agents);
  if (ag.getLastRow() === 1) {
    ag.appendRow(['Test agent (sales@)', 'sales@pocshipping.com', 'Sea, Air', 'yes', 'For testing: reply from the sales@ mailbox like an agent would']);
    ag.appendRow(['Ashok Puthran (Navex)', 'ashok.puthran@navex.ae', 'Sea, Air', 'no', 'Set active to "yes" when going live']);
  }
  const old = sheet_({ name: 'Sheet1' });
  if (old && old.getLastRow() === 0) ss.deleteSheet(old);

  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('checkReplies').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('dailyFollowups').timeBased().everyDays(1).atHour(10).create();
  ss.toast('POC Desk is set up. Next: Deploy → New deployment → Web app.', 'POC Desk', 10);
}

/* ============================================================ WEBSITE FORM → NEW CARD */

function doPost(e) {
  const p = (e && e.parameter) || {};
  if (p.website) return json_({ ok: true }); // spam trap
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const row = newRow_(p, 'Website');
    appendRow_(TABS.enq, row);
    alertNewCard_(row);
  } finally { lock.releaseLock(); }
  return json_({ ok: true });
}

function newRow_(p, source) {
  const isAir = /air/i.test(p.mode || '');
  const ref = /^POC-\d{6}-[A-Z0-9]{4}$/.test(p.reference || '') ? p.reference : makeRef_();
  return {
    reference: ref, received_at: new Date(), status: 'New', source: source,
    mode: isAir ? 'Air freight' : 'Sea freight',
    shipment_type: isAir ? 'Air' : (p.shipment_type || 'FCL'),
    origin: p.origin || '', destination: p.destination || '', cargo: cargoText_(p),
    commodity: p.commodity || '', weight_kg: p.weight_kg || '', hazardous: p.hazardous || '',
    service: p.service || '', ready_date: p.ready_date || '', name: p.name || '', company: p.company || '',
    email: p.email || '', phone: p.phone || '', notes: p.notes || '', page: p.page || ''
  };
}

function cargoText_(p) {
  if (p.cargo) return p.cargo;
  if (/air/i.test(p.mode || '')) return [p.pieces ? p.pieces + ' pcs' : '', p.dimensions ? p.dimensions + ' cm' : ''].filter(String).join(', ');
  if (p.shipment_type === 'LCL') return ['LCL', p.packages ? p.packages + ' pkgs' : '', p.volume_cbm ? p.volume_cbm + ' CBM' : ''].filter(String).join(' ');
  return (p.container_qty || 1) + ' x ' + (p.container_type || 'container');
}

/* Reads the WhatsApp message the website creates ("*Sea freight quote request* (POC-…)") */
function parseWebsiteMessage_(text) {
  const t = String(text || '');
  const get = label => { const m = new RegExp('^\\s*' + label + ':\\s*(.+)$', 'mi').exec(t); return m ? m[1].trim().replace(/^-$/, '') : ''; };
  const ref = (/(POC-\d{6}-[A-Z0-9]{4})/.exec(t) || [])[1] || '';
  const type = get('Type');
  const p = {
    reference: ref, mode: /air/i.test(t.split('\n')[0] + ' ' + type) ? 'Air freight' : 'Sea freight',
    shipment_type: /LCL/i.test(type) ? 'LCL' : 'FCL', origin: get('From'), destination: get('To'),
    commodity: get('Commodity'), weight_kg: get('Total weight').replace(/\s*kg/i, ''), hazardous: get('Hazardous'),
    service: get('Service'), ready_date: get('Cargo ready'), name: get('Name'), company: get('Company'),
    email: get('Email'), phone: get('Phone'), notes: get('Notes')
  };
  const cont = get('Container'), pcs = get('Pieces'), pk = get('Packages'), vol = get('Volume'), dim = get('Dimensions');
  p.cargo = cont || [pcs ? pcs + ' pcs' : '', dim ? dim + ' cm' : '', pk ? pk + ' pkgs' : '', vol].filter(String).join(', ');
  return p;
}

/* ============================================================ WEB APP (the cards) */

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!cfg_('APP_URL')) { try { setCfg_('APP_URL', ScriptApp.getService().getUrl()); } catch (err) {} }
  if (p.k !== cfg_('APP_KEY')) {
    return HtmlService.createHtmlOutput('<p style="font-family:Arial;padding:40px">POC Desk is running. Open it from the link in your alert email.</p>').setTitle('POC Desk');
  }
  const html = APP_HTML.replace('__KEY__', cfg_('APP_KEY'));
  return HtmlService.createHtmlOutput(html).setTitle('POC Desk')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function auth_(key) { if (key !== cfg_('APP_KEY')) throw new Error('Not allowed'); }

function api_list(key) {
  auth_(key);
  const rows = readAll_(TABS.enq).map(r => clean_(r.data));
  const agents = readAll_(TABS.agents).map(r => r.data).filter(a => String(a.active).toLowerCase().indexOf('y') === 0 && a.email)
    .map(a => ({ name: String(a.name), email: String(a.email), modes: String(a.modes || '') }));
  const settings = { sea: num_(cfg_('MARKUP_SEA_PCT')), air: num_(cfg_('MARKUP_AIR_PCT')), minUsd: num_(cfg_('MIN_PROFIT_USD')), aed: num_(cfg_('USD_TO_AED')) || 3.6725, round: num_(cfg_('ROUND_UP_TO')) || 1 };
  const customers = readAll_(TABS.customers).map(r => r.data).filter(c => c.markup_pct !== '');
  rows.forEach(r => { r.default_markup = markupFor_(r, customers, settings); });
  rows.sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)));
  return { rows: rows, agents: agents, settings: settings };
}

function api_new(key, form, rawText) {
  auth_(key);
  let p = form || {};
  if (rawText && /POC-\d{6}-[A-Z0-9]{4}|quote request/i.test(rawText)) p = Object.assign(parseWebsiteMessage_(rawText), clearEmpty_(form || {}));
  else if (rawText) p.notes = [p.notes, rawText].filter(String).join('\n');
  const row = newRow_(p, p.source || (rawText ? 'WhatsApp' : 'Phone'));
  const existing = findRow_(TABS.enq, 'reference', row.reference);
  if (existing) return { ok: false, message: 'Already in POC Desk: ' + row.reference };
  appendRow_(TABS.enq, row);
  return { ok: true, reference: row.reference };
}

function api_save(key, ref, fields) {
  auth_(key);
  const r = findRow_(TABS.enq, 'reference', ref); if (!r) throw new Error('Not found: ' + ref);
  setValues_(TABS.enq, r.row, editable_(fields));
  return { ok: true };
}

function api_sendToAgent(key, ref, fields, agentEmail) {
  auth_(key);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const r = findRow_(TABS.enq, 'reference', ref); if (!r) throw new Error('Not found: ' + ref);
    if (r.data.status !== 'New') return { ok: false, message: 'Already sent (' + r.data.status + ').' };
    if (!agentEmail) return { ok: false, message: 'Choose an agent first.' };
    setValues_(TABS.enq, r.row, editable_(fields));
    const d = Object.assign({}, r.data, editable_(fields));
    if (!d.origin || !d.destination) return { ok: false, message: 'From and To are needed.' };
    const isAir = /air/i.test(d.mode);
    const subject = 'RFQ [' + ref + '] ' + (isAir ? 'Air' : (d.shipment_type || 'Sea')) + ': ' + d.origin + ' → ' + d.destination + (d.cargo ? ' | ' + d.cargo : '');
    const lines = [
      'Dear partner,', '', 'Please quote your best rate for the shipment below (ref ' + ref + '):', '',
      'Mode: ' + d.mode + (isAir ? '' : ' — ' + (d.shipment_type || '')),
      'From: ' + d.origin, 'To: ' + d.destination, 'Cargo: ' + (d.cargo || '-'),
      'Commodity: ' + (d.commodity || '-'), 'Total weight: ' + (d.weight_kg ? d.weight_kg + ' kg' : '-'),
      'Hazardous: ' + (d.hazardous || '-'), 'Service: ' + (d.service || '-'),
      'Cargo ready: ' + (d.ready_date ? fmtDate_(d.ready_date) : '-')
    ];
    if (d.notes) lines.push('Notes: ' + d.notes);
    lines.push('', 'Please include the all-in total, currency, what is included / excluded, transit time and validity.',
      'Kindly keep [' + ref + '] in the subject when replying.', '', cfg_('SIGNATURE'));
    GmailApp.sendEmail(agentEmail, subject, lines.join('\n'), { name: cfg_('COMPANY_NAME') });
    setValues_(TABS.enq, r.row, { status: 'Sent to agent', agent_email: agentEmail, sent_to_agent_at: new Date() });
    return { ok: true, message: 'Sent to ' + agentEmail };
  } finally { lock.releaseLock(); }
}

function api_sendQuote(key, ref, fields) {
  auth_(key);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const r = findRow_(TABS.enq, 'reference', ref); if (!r) throw new Error('Not found: ' + ref);
    if (r.data.quoted_at) return { ok: false, message: 'Quote already sent.' };
    setValues_(TABS.enq, r.row, editable_(fields));
    const d = Object.assign({}, r.data, editable_(fields));
    if (!(num_(d.sell_price) > 0)) return { ok: false, message: 'Enter the price for the customer.' };
    if (!d.email) return { ok: false, message: 'No customer email on this card.' };
    const subject = 'Your ' + (/air/i.test(d.mode) ? 'air freight' : 'shipping') + ' quote [' + ref + ']: ' + d.origin + ' → ' + d.destination;
    GmailApp.sendEmail(d.email, subject, 'Quotation ' + ref + ': ' + d.currency + ' ' + d.sell_price + '. Please view this email in HTML.',
      { name: cfg_('COMPANY_NAME'), htmlBody: quoteHtml_(ref, d) });
    setValues_(TABS.enq, r.row, { status: 'Quoted', quoted_at: new Date() });
    return { ok: true, message: 'Quote sent to ' + d.email };
  } finally { lock.releaseLock(); }
}

function api_status(key, ref, status) {
  auth_(key);
  if (['Won', 'Lost', 'Dropped', 'New', 'Rate in'].indexOf(status) < 0) throw new Error('Bad status');
  const r = findRow_(TABS.enq, 'reference', ref); if (!r) throw new Error('Not found: ' + ref);
  const wasWon = r.data.status === 'Won';
  setValues_(TABS.enq, r.row, { status: status, closed_at: ['Won', 'Lost', 'Dropped'].indexOf(status) >= 0 ? new Date() : '' });
  if (status === 'Won' && !wasWon && r.data.email) {
    sendBookingConfirmation_(r.data);
    return { ok: true, message: 'Booking confirmation sent to ' + r.data.email };
  }
  return { ok: true };
}

/* Sent to the customer when the card is marked Won — replies on the quote thread if it can find it */
function sendBookingConfirmation_(d) {
  const ref = d.reference, name = d.name || 'Sir/Madam';
  const text = 'Dear ' + name + ',\n\nThank you for confirming. Your booking ' + ref + ' (' + d.origin + ' → ' + d.destination + ', ' + d.cargo + ') is confirmed at ' + d.currency + ' ' + Number(d.sell_price).toLocaleString('en-US') + '.\n\nOur team will contact you shortly with the next steps: shipper details, cargo pick-up / delivery to port, and documents (commercial invoice, packing list).\n\n' + cfg_('SIGNATURE');
  const html = '<div style="font-family:Arial,sans-serif;max-width:600px;color:#0A1A2F">' +
    '<div style="background:#0A1A2F;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0"><img src="' + esc_(cfg_('LOGO_URL')) + '" width="36" height="36" alt="" style="vertical-align:middle;border-radius:8px;margin-right:10px">' +
    '<b style="font-size:18px;vertical-align:middle">Booking confirmed</b><br><span style="color:#9FB2C9;font-size:12px">' + esc_(ref) + '</span></div>' +
    '<div style="border:1px solid #E3E8EF;border-top:0;padding:20px;border-radius:0 0 12px 12px;white-space:pre-line">' + esc_(text) + '</div></div>';
  const subject = 'Booking confirmed [' + ref + ']: ' + d.origin + ' → ' + d.destination;
  const th = GmailApp.search('subject:"' + ref + '" to:' + d.email, 0, 1);
  if (th.length) th[0].reply(text, { name: cfg_('COMPANY_NAME'), htmlBody: html });
  else GmailApp.sendEmail(d.email, subject, text, { name: cfg_('COMPANY_NAME'), htmlBody: html });
}

/* Rough "yes" detector for customer replies */
function looksLikeYes_(text) {
  const t = String(text || '').slice(0, 400);
  if (/\b(not|no|don'?t|cannot|can'?t|too (high|expensive)|cancel)\b/i.test(t)) return false;
  return /\b(ok(ay)?|confirm(ed)?|go ahead|proceed|book(ed)? it|please book|accept(ed)?|agreed?|approved?|done|fine)\b/i.test(t);
}

function api_checkNow(key) { auth_(key); return { ok: true, found: checkReplies() }; }

/* ============================================================ AGENT REPLIES (every 10 min) */

function checkReplies() {
  const lock = LockService.getScriptLock(); if (!lock.tryLock(5000)) return 0;
  let found = 0;
  try {
    const me = [Session.getEffectiveUser().getEmail()].concat(GmailApp.getAliases()).map(s => s.toLowerCase());
    const rows = readAll_(TABS.enq);
    const byRef = {}; rows.forEach(r => { byRef[r.data.reference] = r; });
    GmailApp.search('subject:POC newer_than:30d', 0, 100).forEach(t => {
      t.getMessages().forEach(m => {
        const ref = (/\[(POC-\d{6}-[A-Z0-9]{4})\]/.exec(m.getSubject()) || [])[1];
        if (!ref || !byRef[ref]) return;
        const from = emailOnly_(m.getFrom());
        if (me.indexOf(from) >= 0) return;
        const r = byRef[ref], d = r.data, when = m.getDate();
        const text = cleanBody_(m.getPlainBody());
        if (from === String(d.agent_email || '').toLowerCase() && d.status === 'Sent to agent') {
          if (d.agent_reply_at && new Date(d.agent_reply_at) >= when) return; // already seen
          const guess = guessPrice_(text);
          setValues_(TABS.enq, r.row, {
            status: 'Rate in', agent_reply: text.slice(0, 3000), agent_reply_at: when,
            agent_reply_link: 'https://mail.google.com/mail/u/0/#all/' + m.getId(),
            buy_price: d.buy_price || guess.amount || '', currency: d.currency || guess.currency || 'USD'
          });
          d.status = 'Rate in'; d.agent_reply_at = when;
          alert_('Rate in for ' + ref + ' — tap to price it', ref, d, 'The agent replied' + (guess.amount ? ' (looks like ' + guess.currency + ' ' + guess.amount + ')' : '') + ':\n\n' + text.slice(0, 800));
          found++;
        } else if (from === String(d.email || '').toLowerCase() ||
                   (d.status === 'Quoted' && /quote \[/i.test(m.getSubject()) && from !== String(d.agent_email || '').toLowerCase())) {
          if (d.customer_reply_at && new Date(d.customer_reply_at) >= when) return; // already seen
          setValues_(TABS.enq, r.row, { customer_reply_at: when });
          d.customer_reply_at = when;
          const yes = looksLikeYes_(text);
          alert_((yes ? '🎉 Looks like a YES — ' : '') + 'Customer replied on ' + ref, ref, d, (d.name || from) + ' (' + from + ') wrote:\n\n' + text.slice(0, 1200) +
            (yes ? '\n\nIf this is a confirmation, open the card and tap Won. That sends the booking confirmation to the customer.' : ''));
          found++;
        }
      });
    });
  } finally { lock.releaseLock(); }
  return found;
}

function guessPrice_(text) {
  const t = String(text).replace(/ /g, ' ');
  let m = /(USD|US\$|AED|EUR|\$)\s?([0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?|[0-9]{2,7}(?:\.[0-9]{1,2})?)/i.exec(t);
  if (m) return { currency: /AED/i.test(m[1]) ? 'AED' : /EUR/i.test(m[1]) ? 'EUR' : 'USD', amount: m[2].replace(/,/g, '') };
  m = /\b([0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?|[0-9]{2,7}(?:\.[0-9]{1,2})?)\s?(USD|AED|EUR)\b/i.exec(t);
  if (m) return { currency: m[2].toUpperCase(), amount: m[1].replace(/,/g, '') };
  return {};
}

/* ============================================================ FOLLOW-UPS (daily) */

function dailyFollowups() {
  const days = num_(cfg_('FOLLOWUP_DAYS')) || 3, now = new Date();
  readAll_(TABS.enq).forEach(r => {
    const d = r.data;
    if (d.status !== 'Quoted' || !d.quoted_at || d.followup_sent || !d.email) return;
    if ((now - new Date(d.quoted_at)) / 864e5 < days) return;
    if (d.customer_reply_at && new Date(d.customer_reply_at) > new Date(d.quoted_at)) return; // customer already replied
    const body = 'Dear ' + (d.name || 'Sir/Madam') + ',\n\nJust following up on our quotation ' + d.reference + ' (' + d.origin + ' → ' + d.destination + '). Shall we go ahead with the booking, or can we help with anything else?\n\n' + cfg_('SIGNATURE');
    const th = GmailApp.search('subject:"' + d.reference + '" to:' + d.email, 0, 1);
    if (th.length) th[0].reply(body, { name: cfg_('COMPANY_NAME') });
    else GmailApp.sendEmail(d.email, 'Following up: quote [' + d.reference + ']', body, { name: cfg_('COMPANY_NAME') });
    setValues_(TABS.enq, r.row, { followup_sent: new Date() });
  });
}

/* ============================================================ EMAILS */

function alertNewCard_(d) {
  alert_('New enquiry ' + d.reference + ': ' + (d.origin || '?') + ' → ' + (d.destination || '?'), d.reference, d,
    'From the ' + String(d.source).toLowerCase() + '. Check the details and tap "Send to agent".');
}

function alert_(subject, ref, d, intro) {
  const to = String(cfg_('ALERT_EMAILS') || Session.getEffectiveUser().getEmail());
  const link = appLink_(ref);
  const rows = [['Route', (d.origin || '?') + ' → ' + (d.destination || '?')], ['Mode', d.mode + (d.shipment_type && d.shipment_type !== 'Air' ? ' · ' + d.shipment_type : '')],
    ['Cargo', [d.cargo, d.commodity, d.weight_kg ? d.weight_kg + ' kg' : ''].filter(String).join(' · ')], ['Customer', [d.name, d.company].filter(String).join(', ')]];
  const html = '<div style="font-family:Arial,sans-serif;max-width:520px;color:#0A1A2F">' +
    '<p style="margin:0 0 6px;color:#5B6878;font-size:13px">POC Desk · ' + esc_(ref) + '</p>' +
    '<p style="white-space:pre-line">' + esc_(intro) + '</p>' +
    '<table style="font-size:14px;border-collapse:collapse;margin:10px 0">' + rows.map(x => '<tr><td style="padding:4px 14px 4px 0;color:#5B6878">' + x[0] + '</td><td>' + esc_(x[1]) + '</td></tr>').join('') + '</table>' +
    '<p><a href="' + link + '" style="display:inline-block;background:#FF7A00;color:#0A1A2F;font-weight:bold;padding:12px 20px;border-radius:10px;text-decoration:none">Open card</a></p></div>';
  GmailApp.sendEmail(to, subject, intro + '\n\nOpen card: ' + link, { name: 'POC Desk', htmlBody: html });
}

function quoteHtml_(ref, d) {
  const validity = d.validity || (cfg_('QUOTE_VALIDITY_DAYS') + ' days');
  const rows = [['Reference', ref], ['Mode', d.mode + (d.shipment_type && d.shipment_type !== 'Air' ? ' — ' + d.shipment_type : '')], ['From', d.origin], ['To', d.destination],
    ['Cargo', d.cargo], ['Commodity', d.commodity], ['Service', serviceText_(d)], ['Estimated transit', d.transit || 'Confirmed at booking'], [/day/i.test(validity) ? 'Valid for' : 'Valid until', validity]].filter(x => x[1]);
  return '<div style="font-family:Arial,sans-serif;max-width:600px;color:#0A1A2F">' +
    '<div style="background:#0A1A2F;color:#fff;padding:16px 20px;border-radius:12px 12px 0 0"><img src="' + esc_(cfg_('LOGO_URL')) + '" width="36" height="36" alt="" style="vertical-align:middle;border-radius:8px;margin-right:10px">' +
    '<b style="font-size:18px;vertical-align:middle">POC Shipping</b><br><span style="color:#9FB2C9;font-size:12px">Sea &amp; air freight from Dubai · one point of contact</span></div>' +
    '<div style="border:1px solid #E3E8EF;border-top:0;padding:20px;border-radius:0 0 12px 12px">' +
    '<p>Dear ' + esc_(d.name || 'Sir/Madam') + ',</p><p>Thank you for your enquiry. Please find our quotation below.</p>' +
    '<table style="border-collapse:collapse;width:100%;font-size:14px">' + rows.map(x => '<tr><td style="padding:7px 0;border-bottom:1px solid #EEF1F5;color:#5B6878;width:40%">' + esc_(x[0]) + '</td><td style="padding:7px 0;border-bottom:1px solid #EEF1F5">' + esc_(x[1]) + '</td></tr>').join('') +
    '<tr><td style="padding:12px 0;color:#5B6878">Total price</td><td style="padding:12px 0;font-size:20px"><b>' + esc_(d.currency) + ' ' + Number(d.sell_price).toLocaleString('en-US') + '</b></td></tr></table>' +
    (d.quote_notes ? '<p><b>Notes:</b> ' + esc_(d.quote_notes).replace(/\n/g, '<br>') + '</p>' : '') +
    '<p style="font-size:12px;color:#5B6878">' + esc_(cfg_('QUOTE_TERMS')) + '</p>' +
    '<p>To book, simply reply to this email or message us on WhatsApp.</p><p style="white-space:pre-line">' + esc_(cfg_('SIGNATURE')) + '</p></div></div>';
}

function serviceText_(d) {
  const air = /air/i.test(d.mode || ''), s = String(d.service || '');
  return s.replace(/port \/ airport/gi, air ? 'airport' : 'port').replace(/^\w/, c => c.toUpperCase());
}

/* ============================================================ PRICING */

function markupFor_(d, customers, s) {
  const email = String(d.email || '').toLowerCase(), co = String(d.company || '').toLowerCase();
  const c = customers.find(x => (x.email && String(x.email).toLowerCase() === email) || (co && x.company && String(x.company).toLowerCase() === co));
  if (c) return num_(c.markup_pct);
  return /air/i.test(d.mode) ? s.air : s.sea;
}

/* ============================================================ HELPERS */

function ss_() { const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID'); return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet(); }
function sheet_(t) { return ss_().getSheetByName(t.name); }
function header_(t) { const sh = sheet_(t); return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]; }
function readAll_(t) {
  const sh = sheet_(t); if (!sh || sh.getLastRow() < 2) return [];
  const h = header_(t);
  return sh.getRange(2, 1, sh.getLastRow() - 1, h.length).getValues().map((v, i) => { const o = {}; h.forEach((k, j) => { o[k] = v[j]; }); return { row: i + 2, data: o }; })
    .filter(r => Object.keys(r.data).some(k => r.data[k] !== ''));
}
function findRow_(t, k, v) { return readAll_(t).find(r => String(r.data[k]) === String(v)) || null; }
function appendRow_(t, o) { const h = header_(t); sheet_(t).appendRow(h.map(k => o[k] === undefined || o[k] === null ? '' : o[k])); }
function setValues_(t, row, o) { const sh = sheet_(t), h = header_(t); Object.keys(o).forEach(k => { const c = h.indexOf(k); if (c >= 0) sh.getRange(row, c + 1).setValue(o[k]); }); }
const EDITABLE = ['mode', 'shipment_type', 'origin', 'destination', 'cargo', 'commodity', 'weight_kg', 'hazardous', 'service', 'ready_date', 'name', 'company', 'email', 'phone', 'notes', 'buy_price', 'currency', 'transit', 'validity', 'markup_pct', 'sell_price', 'quote_notes'];
function editable_(f) { const o = {}; EDITABLE.forEach(k => { if (f && f[k] !== undefined) o[k] = String(f[k]).slice(0, 2000); }); return o; }
function clearEmpty_(o) { const r = {}; Object.keys(o).forEach(k => { if (o[k] !== '' && o[k] != null) r[k] = o[k]; }); return r; }
function clean_(d) { const o = {}; Object.keys(d).forEach(k => { const v = d[k]; o[k] = v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : v; }); return o; }
let CFG = null;
function cfg_(k) { if (!CFG) { CFG = {}; const sh = sheet_(TABS.settings); if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => { CFG[r[0]] = r[1]; }); } return CFG[k] === undefined ? '' : CFG[k]; }
function setCfg_(k, v) { const sh = sheet_(TABS.settings); const keys = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues().map(r => r[0]); const i = keys.indexOf(k); if (i >= 0) sh.getRange(i + 2, 2).setValue(v); else sh.appendRow([k, v, '']); CFG = null; }
function appLink_(ref) { const u = cfg_('APP_URL') || (function () { try { return ScriptApp.getService().getUrl(); } catch (e) { return ''; } })(); return u + '?k=' + cfg_('APP_KEY') + (ref ? '#' + ref : ''); }
function makeRef_() { const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 4; i++) s += c.charAt(Math.floor(Math.random() * c.length)); return 'POC-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd') + '-' + s; }
function cleanBody_(t) { const out = []; for (const l of String(t || '').split(/\r?\n/)) { if (/^On .+wrote:\s*$/.test(l) || /^-{2,}\s*Original Message/i.test(l) || /^From:\s/.test(l) || /^>/.test(l)) break; out.push(l); } return out.join('\n').replace(/\n{3,}/g, '\n\n').trim(); }
function emailOnly_(f) { const m = /<([^>]+)>/.exec(f); return (m ? m[1] : f).toLowerCase().trim(); }
function num_(v) { const n = parseFloat(String(v === undefined ? '' : v).replace(/[^0-9.\-]/g, '')); return isNaN(n) ? 0 : n; }
function fmtDate_(d) { try { return Utilities.formatDate(new Date(d), Session.getScriptTimeZone(), 'dd MMM yyyy'); } catch (e) { return String(d); } }
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** Run once from the editor to create a sample card and an alert email. */
function testEnquiry() {
  doPost({ parameter: { mode: 'Sea freight', shipment_type: 'FCL', origin: 'Jebel Ali, UAE', destination: 'Mombasa, Kenya', container_type: '40ft High Cube', container_qty: '1', commodity: 'Ceramic tiles', weight_kg: '24000', name: 'Test Customer', email: Session.getEffectiveUser().getEmail(), phone: '+971 50 000 0000', page: '/test' } });
}

/* ============================================================ THE APP PAGE */

const APP_HTML = String.raw`<!doctype html><html><head><meta charset="utf-8"><base target="_top">
<style>
:root{--navy:#0A1A2F;--navy2:#12294A;--orange:#FF7A00;--ot:#B85300;--slate:#5B6878;--line:#E3E8EF;--mist:#F6F8FB;--green:#1B8A4B;--red:#B3261E}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif;background:var(--mist);color:var(--navy)}
header{position:sticky;top:0;z-index:5;background:var(--navy);color:#fff;padding:12px 16px;display:flex;align-items:center;gap:10px}
header b{font-size:17px}header .sp{flex:1}header button{background:var(--orange);color:var(--navy);border:0;border-radius:10px;padding:8px 12px;font-weight:700;font-size:14px}
.tabs{display:flex;gap:6px;padding:10px 16px;background:#fff;border-bottom:1px solid var(--line);overflow-x:auto}
.tabs button{border:1px solid var(--line);background:#fff;border-radius:20px;padding:6px 12px;font-size:14px;color:var(--navy);white-space:nowrap}
.tabs button.on{background:var(--navy);color:#fff;border-color:var(--navy)}
main{padding:12px 16px 80px;max-width:760px;margin:0 auto}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;margin:0 0 12px;overflow:hidden}
.card.open{border-color:var(--navy)}
.head{padding:12px 14px;display:flex;gap:10px;align-items:flex-start;cursor:pointer}
.head .t{flex:1;min-width:0}.route{font-weight:700;font-size:16px}.meta{color:var(--slate);font-size:13px}
.pill{font-size:12px;font-weight:700;border-radius:20px;padding:3px 9px;white-space:nowrap}
.p-New{background:#FFF1E5;color:var(--ot)}.p-Rate{background:#FFF1E5;color:var(--ot)}.p-Sent,.p-Quoted{background:#EEF2F8;color:var(--navy2)}.p-Won{background:#E7F5EC;color:var(--green)}.p-Lost,.p-Dropped{background:#F4F4F4;color:var(--slate)}
.body{border-top:1px solid var(--line);padding:12px 14px;display:none}.card.open .body{display:block}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.grid .w{grid-column:1/-1}
label{display:block;font-size:12px;font-weight:700;color:var(--slate);margin-bottom:3px}
input,select,textarea{width:100%;font:inherit;font-size:16px;padding:9px 10px;border:1px solid #CFD8E3;border-radius:9px;background:#fff;color:var(--navy)}
input.miss{border-color:var(--orange);background:#FFF8F1}
textarea{min-height:64px}.reply{white-space:pre-wrap;background:var(--mist);border:1px solid var(--line);border-radius:9px;padding:10px;font-size:13px;max-height:220px;overflow:auto}
.money{background:var(--mist);border-radius:10px;padding:10px;margin-top:10px}.profit{font-size:13px;color:var(--slate);margin-top:6px}
.acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
.btn{border:0;border-radius:10px;padding:12px 16px;font-weight:700;font-size:15px}.go{background:var(--orange);color:var(--navy);flex:1}.ghost{background:#fff;border:1px solid var(--line);color:var(--navy)}
.won{background:var(--green);color:#fff}.small{font-size:13px;color:var(--slate);margin-top:8px}
.empty{text-align:center;color:var(--slate);padding:40px 10px}.toast{position:fixed;left:16px;right:16px;bottom:16px;background:var(--navy);color:#fff;padding:12px 14px;border-radius:12px;display:none;z-index:9}
dialog{border:0;border-radius:14px;padding:16px;width:min(560px,94vw)}dialog::backdrop{background:rgba(10,26,47,.5)}
h3{margin:0 0 8px}
@media(max-width:480px){.grid{grid-template-columns:1fr}}
</style></head><body>
<header><svg width="30" height="30" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#fff"/><path d="M19 51V27a14 14 0 1 1 14 14" fill="none" stroke="#0A1A2F" stroke-width="7" stroke-linecap="round"/><circle cx="33" cy="27" r="5" fill="#FF7A00"/></svg><b>POC Desk</b><span class="sp"></span><button id="newBtn">+ New</button></header>
<div class="tabs" id="tabs"></div><main id="list"><p class="empty">Loading…</p></main><div class="toast" id="toast"></div>
<dialog id="dlg"><h3>New enquiry</h3>
<p class="small">Paste a WhatsApp message (the website's format is read automatically) or fill the main fields.</p>
<label>WhatsApp / notes</label><textarea id="nRaw" rows="5" placeholder="Paste message here"></textarea>
<div class="grid" style="margin-top:10px"><div><label>Mode</label><select id="nMode"><option>Sea freight</option><option>Air freight</option></select></div><div><label>Source</label><select id="nSource"><option>WhatsApp</option><option>Phone</option><option>Email</option><option>Walk-in</option></select></div>
<div><label>From</label><input id="nOrigin" placeholder="Jebel Ali, UAE"></div><div><label>To</label><input id="nDest" placeholder="Mombasa, Kenya"></div>
<div class="w"><label>Cargo</label><input id="nCargo" placeholder="1 x 40ft HC / 10 pcs 60x40x40"></div>
<div><label>Customer name</label><input id="nName"></div><div><label>Customer email</label><input id="nEmail" type="email"></div>
<div><label>Phone</label><input id="nPhone"></div><div><label>Company</label><input id="nCompany"></div></div>
<div class="acts"><button class="btn go" id="nSave">Create card</button><button class="btn ghost" id="nCancel">Cancel</button></div></dialog>
<script>
var KEY='__KEY__',DATA=null,TAB='todo',OPENREF=(location.hash||'').slice(1);
var TABS=[['todo','To do'],['waiting','Waiting'],['won','Won'],['closed','Closed'],['all','All']];
function el(id){return document.getElementById(id)}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function toast(m){var t=el('toast');t.textContent=m;t.style.display='block';clearTimeout(t._h);t._h=setTimeout(function(){t.style.display='none'},3500)}
function call(fn){var args=[].slice.call(arguments,1);return new Promise(function(ok,no){google.script.run.withSuccessHandler(ok).withFailureHandler(function(e){toast(e.message||String(e));no(e)})[fn].apply(null,[KEY].concat(args))})}
function load(){return call('api_list').then(function(d){DATA=d;render()})}
function group(r){var s=r.status;if(s==='New'||s==='Rate in')return'todo';if(s==='Sent to agent'||s==='Quoted')return'waiting';if(s==='Won')return'won';if(s==='Lost'||s==='Dropped')return'closed';return'todo'}
function render(){
  var counts={todo:0,waiting:0,won:0,closed:0,all:DATA.rows.length};DATA.rows.forEach(function(r){counts[group(r)]++});
  el('tabs').innerHTML=TABS.map(function(t){return'<button data-t="'+t[0]+'" class="'+(TAB===t[0]?'on':'')+'">'+t[1]+' ('+counts[t[0]]+')</button>'}).join('');
  var rows=DATA.rows.filter(function(r){return TAB==='all'||group(r)===TAB});
  if(OPENREF){var hit=DATA.rows.find(function(r){return r.reference===OPENREF});if(hit&&TAB!=='all'&&group(hit)!==TAB){TAB=group(hit);return render()}}
  el('list').innerHTML=rows.length?rows.map(card).join(''):'<p class="empty">Nothing here. New website enquiries appear in "To do".</p>';
  if(OPENREF){var c=document.querySelector('[data-ref="'+OPENREF+'"]');if(c){c.classList.add('open');c.scrollIntoView({block:'start'})}}
}
function f(r,k,lab,opts){var v=r[k]==null?'':r[k];var miss=(opts&&opts.req&&!v)?' miss':'';var type=(opts&&opts.type)||'text';
  if(opts&&opts.ta)return'<div class="'+(opts.w?'w':'')+'"><label>'+lab+'</label><textarea data-k="'+k+'">'+esc(v)+'</textarea></div>';
  if(opts&&opts.sel)return'<div class="'+(opts.w?'w':'')+'"><label>'+lab+'</label><select data-k="'+k+'">'+opts.sel.map(function(o){return'<option'+(String(o)===String(v)?' selected':'')+'>'+esc(o)+'</option>'}).join('')+'</select></div>';
  return'<div class="'+(opts&&opts.w?'w':'')+'"><label>'+lab+'</label><input data-k="'+k+'" type="'+type+'" value="'+esc(v)+'" class="'+miss+'"></div>'}
function card(r){
  var st=r.status||'New',pill='p-'+st.split(' ')[0];
  var h='<div class="card" data-ref="'+esc(r.reference)+'"><div class="head"><div class="t"><div class="route">'+esc(r.origin||'?')+' → '+esc(r.destination||'?')+'</div><div class="meta">'+esc(r.reference)+' · '+esc(r.source||'')+' · '+esc(r.mode||'')+(r.shipment_type&&r.shipment_type!=='Air'?' '+esc(r.shipment_type):'')+' · '+esc(r.cargo||'')+'</div><div class="meta">'+esc([r.name,r.company].filter(Boolean).join(', '))+' · '+esc(String(r.received_at||''))+'</div></div><span class="pill '+pill+'">'+esc(st)+'</span></div><div class="body">';
  if(st==='Rate in'){
    h+='<label>Agent reply</label><div class="reply">'+esc(r.agent_reply||'')+'</div>'+(r.agent_reply_link?'<p class="small"><a href="'+esc(r.agent_reply_link)+'">Open in Gmail</a></p>':'');
    h+='<div class="money"><div class="grid">'+f(r,'buy_price','Agent rate (total)',{req:1,type:'number'})+f(r,'currency','Currency',{sel:['USD','AED','EUR']})+f(r,'markup_pct','Markup %',{type:'number'})+f(r,'sell_price','Price to customer',{req:1,type:'number'})+f(r,'transit','Transit')+f(r,'validity','Valid until')+'</div><div class="profit" data-profit></div></div>';
    h+='<div class="grid" style="margin-top:10px">'+f(r,'quote_notes','Notes on the quote (included / excluded)',{ta:1,w:1})+f(r,'email','Customer email',{req:1,w:1})+'</div>';
    h+='<div class="acts"><button class="btn go" data-a="quote">✅ Send quote</button><button class="btn ghost" data-a="save">Save</button><button class="btn ghost" data-a="drop">✖ Drop</button></div>';
  } else if(st==='New'){
    var ag=DATA.agents.filter(function(a){return !a.modes||new RegExp(/air/i.test(r.mode)?'air':'sea','i').test(a.modes)});if(!ag.length)ag=DATA.agents;
    h+='<div class="grid">'+f(r,'mode','Mode',{sel:['Sea freight','Air freight']})+f(r,'shipment_type','Type',{sel:['FCL','LCL','Air']})+f(r,'origin','From',{req:1})+f(r,'destination','To',{req:1})+f(r,'cargo','Cargo (containers / pieces)',{req:1,w:1})+f(r,'commodity','Commodity',{req:1})+f(r,'weight_kg','Total weight kg',{type:'number'})+f(r,'service','Service')+f(r,'ready_date','Cargo ready')+f(r,'hazardous','Hazardous',{sel:['No','Yes','Not sure','']})+f(r,'notes','Notes for the agent',{ta:1,w:1})+'</div>';
    h+='<p class="small">Customer (not sent to the agent): '+esc([r.name,r.company,r.email,r.phone].filter(Boolean).join(' · '))+'</p>';
    h+='<label>Send to agent</label><select data-agent>'+ag.map(function(a){return'<option value="'+esc(a.email)+'">'+esc(a.name)+' — '+esc(a.email)+'</option>'}).join('')+'</select>';
    h+='<div class="acts"><button class="btn go" data-a="agent">✅ Send to agent</button><button class="btn ghost" data-a="save">Save</button><button class="btn ghost" data-a="drop">✖ Not real</button></div>';
  } else {
    h+='<div class="grid">'+f(r,'name','Customer')+f(r,'email','Email')+f(r,'phone','Phone')+f(r,'company','Company')+'</div>';
    if(r.sell_price)h+='<p class="small">Quoted '+esc(r.currency)+' '+esc(r.sell_price)+' (agent '+esc(r.currency)+' '+esc(r.buy_price)+') on '+esc(r.quoted_at)+'</p>';
    if(r.agent_reply)h+='<details class="small"><summary>Agent reply</summary><div class="reply">'+esc(r.agent_reply)+'</div></details>';
    if(st==='Sent to agent')h+='<p class="small">Waiting for '+esc(r.agent_email)+' (sent '+esc(r.sent_to_agent_at)+'). Replies are checked every 10 minutes.</p><div class="acts"><button class="btn ghost" data-a="check">Check now</button><button class="btn ghost" data-a="rate">Enter rate by hand</button></div>';
    if(st==='Quoted')h+='<div class="acts"><button class="btn won" data-a="won">🎉 Won</button><button class="btn ghost" data-a="lost">Lost</button></div>';
    if(st==='Won'||st==='Lost'||st==='Dropped')h+='<div class="acts"><button class="btn ghost" data-a="reopen">Reopen</button></div>';
  }
  return h+'</div></div>'}
function fields(c){var o={};c.querySelectorAll('[data-k]').forEach(function(i){o[i.getAttribute('data-k')]=i.value});return o}
function recalc(c){var b=c.querySelector('[data-k=buy_price]');if(!b)return;var s=DATA.settings,cur=c.querySelector('[data-k=currency]').value,m=parseFloat(c.querySelector('[data-k=markup_pct]').value)||0,buy=parseFloat(b.value)||0;
  var min=s.minUsd*(cur==='AED'?s.aed:1),sell=buy*(1+m/100);if(sell-buy<min)sell=buy+min;sell=Math.ceil(sell/s.round)*s.round;
  var sp=c.querySelector('[data-k=sell_price]');if(buy>0&&!sp._edited)sp.value=sell;var p=(parseFloat(sp.value)||0)-buy;c.querySelector('[data-profit]').textContent=buy>0?'Profit: '+cur+' '+p.toFixed(0)+(buy?' ('+(p/buy*100).toFixed(1)+'%)':''):'Type the agent rate to see the price.'}
document.addEventListener('click',function(e){
  var t=e.target.closest('[data-t]');if(t){TAB=t.getAttribute('data-t');OPENREF='';render();return}
  var hd=e.target.closest('.head');if(hd){var c=hd.parentNode;c.classList.toggle('open');if(c.classList.contains('open')){OPENREF=c.getAttribute('data-ref');var mk=c.querySelector('[data-k=markup_pct]');if(mk&&!mk.value){var r=DATA.rows.find(function(x){return x.reference===OPENREF});mk.value=r.default_markup}recalc(c)}return}
  var b=e.target.closest('[data-a]');if(!b)return;var c=b.closest('.card'),ref=c.getAttribute('data-ref'),a=b.getAttribute('data-a');b.disabled=true;var done=function(r){if(r&&r.message)toast(r.message);return load()};
  var p;if(a==='save')p=call('api_save',ref,fields(c)).then(function(){toast('Saved')});
  else if(a==='agent'){if(!confirmTap(b,'send to '+c.querySelector('[data-agent] option:checked').textContent.split(' — ')[0]))return b.disabled=false;p=call('api_sendToAgent',ref,fields(c),c.querySelector('[data-agent]').value).then(done)}
  else if(a==='quote'){var sp=c.querySelector('[data-k=sell_price]').value,cu=c.querySelector('[data-k=currency]').value;if(!confirmTap(b,'send '+cu+' '+sp))return b.disabled=false;p=call('api_sendQuote',ref,fields(c)).then(done)}
  else if(a==='drop')p=call('api_status',ref,'Dropped').then(done);else if(a==='won'){if(!confirmTap(b,'Won + email customer'))return b.disabled=false;p=call('api_status',ref,'Won').then(done)}else if(a==='lost')p=call('api_status',ref,'Lost').then(done);
  else if(a==='reopen')p=call('api_status',ref,'New').then(done);else if(a==='rate')p=call('api_status',ref,'Rate in').then(done);
  else if(a==='check')p=call('api_checkNow').then(function(r){toast(r.found?'New reply found':'No new reply yet');return load()});
  if(p)p.catch(function(){}).then(function(){b.disabled=false})});
function confirmTap(b,m){if(b._armed)return true;b._armed=true;b._label=b.textContent;b.textContent='Tap again: '+m;setTimeout(function(){if(b._armed){b._armed=false;b.textContent=b._label}},5000);return false}
document.addEventListener('input',function(e){var c=e.target.closest('.card');if(!c)return;if(e.target.getAttribute('data-k')==='sell_price')e.target._edited=true;if(/buy_price|markup_pct|currency/.test(e.target.getAttribute('data-k')||''))recalc(c)});
el('newBtn').onclick=function(){el('dlg').showModal()};el('nCancel').onclick=function(){el('dlg').close()};
el('nSave').onclick=function(){var form={mode:el('nMode').value,source:el('nSource').value,origin:el('nOrigin').value,destination:el('nDest').value,cargo:el('nCargo').value,name:el('nName').value,email:el('nEmail').value,phone:el('nPhone').value,company:el('nCompany').value};
  call('api_new',form,el('nRaw').value).then(function(r){if(!r.ok)return toast(r.message);el('dlg').close();['nRaw','nOrigin','nDest','nCargo','nName','nEmail','nPhone','nCompany'].forEach(function(i){el(i).value=''});OPENREF=r.reference;TAB='todo';toast('Card created');return load()})};
load();setInterval(function(){if(!document.querySelector('.card.open'))load()},60000);
</script></body></html>`;
