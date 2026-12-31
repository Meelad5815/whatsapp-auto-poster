// MRK WhatsApp Auto Poster - real server-side WhatsApp integration.
const express = require('express');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const QRCode = require('qrcode');
const puppeteer = require('puppeteer');
const cheerio = require('cheerio');
const cron = require('node-cron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const dns = require('node:dns').promises;
const ipaddr = require('ipaddr.js');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');
const AUTOMATIONS_FILE = path.join(DATA_DIR, 'automations.json');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const ALLOWED_INTERVALS = new Set(['instant', '5', '15', '30', '60', '360', '1440']);

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  next();
});
app.use((req, res, next) => {
  if (/^\\/(?:data|\\.wwebjs_auth|\\.wwebjs_cache)(?:\\/|$)/i.test(req.path)) return res.sendStatus(404);
  next();
});
app.use(express.static(path.join(__dirname), { dotfiles: 'deny', index: 'index.html' }));

let whatsappClient = null;
let qrCodeData = null;
let connectionState = 'disconnected';
let availableChats = [];
let clientStarting = false;
let automations = loadAutomations();
let processing = false;

function loadAutomations() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const value = JSON.parse(fs.readFileSync(AUTOMATIONS_FILE, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
function persistAutomations() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = AUTOMATIONS_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(automations, null, 2), { mode: 0o600 });
  fs.renameSync(temp, AUTOMATIONS_FILE);
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function requireAdmin(req, res, next) {
  if (!ADMIN_TOKEN) return res.status(503).json({ error: 'Server setup required: configure ADMIN_TOKEN in the server environment.' });
  const supplied = req.get('x-admin-token') || '';
  if (!safeEqual(supplied, ADMIN_TOKEN)) return res.status(401).json({ error: 'Admin authentication required.' });
  next();
}
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  return requireAdmin(req, res, next);
});

function publicAutomation(a) {
  const { lastSentKeys, ...safe } = a;
  return safe;
}
async function validatePublicUrl(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('Enter a valid website URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS URLs are allowed.');
  const host = parsed.hostname.replace(/^\\[|\\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('Private and local network URLs are not allowed.');
  let addresses;
  try { addresses = ipaddr.isValid(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true }); }
  catch { throw new Error('Website hostname could not be resolved.'); }
  if (!addresses.length || addresses.some(item => {
    try { return ipaddr.process(item.address).range() !== 'unicast'; } catch { return true; }
  })) throw new Error('Private, reserved and local network destinations are not allowed.');
  return parsed.href;
}
async function isPublicRequestUrl(value) {
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    const host = parsed.hostname.replace(/^\\[|\\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false;
    const addresses = ipaddr.isValid(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
    return addresses.length > 0 && addresses.every(item => ipaddr.process(item.address).range() === 'unicast');
  } catch { return false; }
}
function formatMessage(template, data, addTimestamp) {
  let message = String(template || '');
  for (const key of ['title', 'description', 'price', 'link', 'image']) {
    message = message.replace(new RegExp('\\{\\{' + key + '\\}\\}', 'g'), String(data[key] || ''));
  }
  if (addTimestamp) message += '\n\n' + new Date().toLocaleString('en-PK', { timeZone: 'Asia/Karachi' });
  return message.trim();
}
async function scrapeWebsite(url, scrapeType = 'text', limit = 5, customSelector = '') {
  const safeUrl = await validatePublicUrl(url);
  const count = Math.max(1, Math.min(50, Number(limit) || 5));
  const scrapeBrowser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await scrapeBrowser.newPage();
    await page.setRequestInterception(true);
    page.on('request', async request => {
      if (request.url().startsWith('data:')) return request.continue();
      if (await isPublicRequestUrl(request.url())) return request.continue();
      return request.abort();
    });
    await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const $ = cheerio.load(await page.content());
    const results = [];
    const push = item => { if (item.title && results.length < count) results.push(item); };
    if (scrapeType === 'images') {
      $('img').each((_, el) => push({ title: $(el).attr('alt') || 'Image', image: new URL($(el).attr('src') || '', safeUrl).href, link: safeUrl }));
    } else if (scrapeType === 'products') {
      $('.product, [class*="product"]').each((_, el) => push({
        title: $(el).find('h1,h2,h3,.title,[class*="title"]').first().text().trim(),
        price: $(el).find('.price,[class*="price"]').first().text().trim(),
        link: new URL($(el).find('a').first().attr('href') || safeUrl, safeUrl).href
      }));
    } else if (scrapeType === 'custom' && customSelector) {
      $(customSelector).each((_, el) => push({ title: $(el).text().trim(), description: '', link: safeUrl }));
    } else if (scrapeType === 'headlines') {
      $('h1,h2,h3').each((_, el) => push({ title: $(el).text().trim(), description: '', link: new URL($(el).find('a').attr('href') || $(el).closest('a').attr('href') || safeUrl, safeUrl).href }));
    } else {
      $('article,.article,[class*="post"]').each((_, el) => push({
        title: $(el).find('h1,h2,h3').first().text().trim(),
        description: $(el).find('p').first().text().trim(),
        link: new URL($(el).find('a').first().attr('href') || safeUrl, safeUrl).href
      }));
      if (!results.length) $('h1,h2,h3').each((_, el) => push({ title: $(el).text().trim(), description: '', link: safeUrl }));
    }
    return results;
  } finally {
    await scrapeBrowser.close().catch(() => {});
  }
}
function requireConnected() {
  if (!whatsappClient || connectionState !== 'connected') throw new Error('WhatsApp is not connected. Connect and scan the QR code first.');
}
async function refreshGroups() {
  requireConnected();
  const chats = await whatsappClient.getChats();
  availableChats = chats.filter(c => c.isGroup).map(c => ({
    id: c.id._serialized, name: c.name || 'Unnamed group',
    participants: Array.isArray(c.participants) ? c.participants.length : 0
  }));
}
async function sendMessage(chatId, message, mediaUrl) {
  requireConnected();
  if (!availableChats.some(g => g.id === chatId)) throw new Error('Selected group is not in the current WhatsApp group list.');
  if (mediaUrl) {
    const media = await MessageMedia.fromUrl(await validatePublicUrl(mediaUrl), { unsafeMime: false });
    await whatsappClient.sendMessage(chatId, media, { caption: message });
  } else {
    await whatsappClient.sendMessage(chatId, message);
  }
}
async function runAutomation(a) {
  if (a.status !== 'active') return;
  const items = await scrapeWebsite(a.url, a.scrapeType, a.maxPosts, a.customSelector);
  let sent = 0;
  for (const groupId of a.groups) {
    for (const item of items) {
      const key = crypto.createHash('sha256').update(groupId + ':' + JSON.stringify(item)).digest('hex');
      if (a.avoidDuplicates && a.lastSentKeys.includes(key)) continue;
      const message = formatMessage(a.template, item, a.addTimestamp);
      await sendMessage(groupId, message, a.includeImages ? item.image : null);
      a.lastSentKeys.push(key);
      a.lastSentKeys = a.lastSentKeys.slice(-500);
      sent++;
      await new Promise(resolve => setTimeout(resolve, 2500));
      persistAutomations();
    }
  }
  a.totalPosts = (a.totalPosts || 0) + sent;
  a.lastRunAt = new Date().toISOString();
  a.lastError = null;
  if (a.interval === 'instant') a.status = 'completed';
  else a.nextRunAt = Date.now() + Number(a.interval) * 60000;
  persistAutomations();
  return sent;
}
async function processDueAutomations() {
  if (processing || connectionState !== 'connected') return;
  processing = true;
  try {
    for (const a of automations) {
      if (a.status === 'active' && a.nextRunAt <= Date.now()) {
        try { await runAutomation(a); }
        catch (error) {
          a.lastError = error.message;
          a.lastRunAt = new Date().toISOString();
          if (a.interval === 'instant') a.status = 'failed';
          else a.nextRunAt = Date.now() + Math.max(5, Number(a.interval)) * 60000;
          persistAutomations();
        }
      }
    }
  } finally { processing = false; }
}

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'MRK WhatsApp Auto Poster' }));
app.get('/api/status', (req, res) => res.json({
  connected: connectionState === 'connected', state: connectionState,
  groupsCount: availableChats.length, qrAvailable: Boolean(qrCodeData),
  adminConfigured: Boolean(ADMIN_TOKEN)
}));
app.post('/api/connect', async (req, res) => {
  if (connectionState === 'connected') return res.json({ success: true, state: connectionState });
  if (clientStarting) return res.json({ success: true, state: connectionState });
  try {
    clientStarting = true;
    connectionState = 'connecting';
    whatsappClient = new Client({
      authStrategy: new LocalAuth({ clientId: 'mrk-auto-poster' }),
      puppeteer: { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] }
    });
    whatsappClient.on('qr', async qr => { qrCodeData = await QRCode.toDataURL(qr); connectionState = 'qr'; });
    whatsappClient.on('authenticated', () => { connectionState = 'authenticated'; qrCodeData = null; });
    whatsappClient.on('ready', async () => {
      connectionState = 'connected'; qrCodeData = null; clientStarting = false;
      try { await refreshGroups(); } catch (e) { console.error('Group refresh failed:', e.message); }
    });
    whatsappClient.on('auth_failure', message => { connectionState = 'auth_failure'; clientStarting = false; console.error('WhatsApp auth failure:', message); });
    whatsappClient.on('disconnected', reason => { connectionState = 'disconnected'; clientStarting = false; availableChats = []; console.warn('WhatsApp disconnected:', reason); });
    await whatsappClient.initialize();
    res.json({ success: true, state: connectionState });
  } catch (error) {
    clientStarting = false; connectionState = 'error';
    res.status(500).json({ error: error.message });
  }
});
app.get('/api/qrcode', (req, res) => qrCodeData ? res.json({ qrCode: qrCodeData }) : res.status(404).json({ error: 'QR code is not available. Start connection and wait for QR.' }));
app.get('/api/groups', async (req, res) => {
  try { await refreshGroups(); res.json({ groups: availableChats }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/scrape', async (req, res) => {
  try {
    const { url, scrapeType, limit, customSelector } = req.body || {};
    const data = await scrapeWebsite(url, scrapeType, limit, customSelector);
    res.json({ success: true, data });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/automations', (req, res) => res.json({ automations: automations.map(publicAutomation) }));
app.post('/api/automations', async (req, res) => {
  try {
    const b = req.body || {};
    const url = await validatePublicUrl(b.url);
    if (!Array.isArray(b.groups) || !b.groups.length) throw new Error('Select at least one WhatsApp group.');
    if (!b.groups.every(id => availableChats.some(g => g.id === id))) throw new Error('Refresh groups and select valid groups from this connected account.');
    if (!ALLOWED_INTERVALS.has(String(b.interval))) throw new Error('Unsupported posting interval.');
    if (!String(b.template || '').trim()) throw new Error('Message template is required.');
    const a = {
      id: crypto.randomUUID(), url, scrapeType: b.scrapeType || 'text',
      customSelector: String(b.customSelector || ''), template: String(b.template),
      groups: b.groups, interval: String(b.interval), maxPosts: Math.max(1, Math.min(20, Number(b.maxPosts) || 5)),
      includeImages: Boolean(b.includeImages), avoidDuplicates: b.avoidDuplicates !== false,
      addTimestamp: Boolean(b.addTimestamp), status: 'active', createdAt: new Date().toISOString(),
      nextRunAt: Date.now(), lastRunAt: null, totalPosts: 0, lastError: null, lastSentKeys: []
    };
    automations.push(a); persistAutomations();
    res.status(201).json({ success: true, automation: publicAutomation(a) });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.patch('/api/automations/:id', (req, res) => {
  const a = automations.find(item => item.id === req.params.id);
  if (!a) return res.status(404).json({ error: 'Automation not found.' });
  if (req.body.status && ['active', 'paused'].includes(req.body.status)) {
    a.status = req.body.status;
    if (a.status === 'active') a.nextRunAt = Date.now();
  }
  persistAutomations();
  res.json({ success: true, automation: publicAutomation(a) });
});
app.delete('/api/automations/:id', (req, res) => {
  const before = automations.length;
  automations = automations.filter(a => a.id !== req.params.id);
  if (before === automations.length) return res.status(404).json({ error: 'Automation not found.' });
  persistAutomations();
  res.json({ success: true });
});
app.post('/api/send', async (req, res) => {
  try {
    const { groups, message, mediaUrl } = req.body || {};
    if (!Array.isArray(groups) || !groups.length || !String(message || '').trim()) throw new Error('Choose groups and enter a message.');
    let sent = 0;
    for (const id of groups) { await sendMessage(id, String(message), mediaUrl || null); sent++; await new Promise(resolve => setTimeout(resolve, 2500)); }
    res.json({ success: true, sent });
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/disconnect', async (req, res) => {
  try {
    if (whatsappClient) await whatsappClient.destroy();
    whatsappClient = null; connectionState = 'disconnected'; qrCodeData = null; availableChats = [];
    clientStarting = false;
    res.json({ success: true });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

cron.schedule('* * * * *', processDueAutomations, { timezone: 'Asia/Karachi' });
if (require.main === module) app.listen(PORT, '0.0.0.0', () => {
  console.log('MRK WhatsApp Auto Poster listening on port ' + PORT);
  if (!ADMIN_TOKEN) console.warn('ADMIN_TOKEN is not configured; protected API endpoints are disabled.');
});
module.exports = { app, formatMessage, validatePublicUrl };
