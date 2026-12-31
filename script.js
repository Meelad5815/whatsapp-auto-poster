let adminToken = sessionStorage.getItem('mrkAdminToken') || '';
let whatsappConnected = false;
let availableGroups = [];
let activeAutomations = [];

document.addEventListener('DOMContentLoaded', async () => {
  if (!adminToken) adminToken = prompt('Enter your MRK Auto Poster admin token (ADMIN_TOKEN):') || '';
  if (adminToken) sessionStorage.setItem('mrkAdminToken', adminToken);
  if (!adminToken) { showNotification('Admin token is required. Refresh and enter it to manage WhatsApp.', 'error'); return; }
  try {
    await refreshStatus();
    await loadAutomations();
    setInterval(refreshStatus, 10000);
  } catch (error) { showNotification(error.message, 'error'); }
  setupFormHandlers();
});
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', 'x-admin-token': adminToken, ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ')');
  return data;
}
async function refreshStatus() {
  const data = await api('/api/status');
  whatsappConnected = data.connected;
  updateConnectionStatus(data.connected, data.state);
  if (data.connected && availableGroups.length === 0) await loadWhatsAppGroups();
}
function updateConnectionStatus(connected, state = '') {
  const dot = document.querySelector('.status-dot');
  const text = document.getElementById('statusText');
  if (dot) dot.className = 'status-dot ' + (connected ? 'online' : 'offline');
  if (text) text.textContent = connected ? 'WhatsApp Connected' : (state === 'qr' ? 'Waiting for QR scan' : state === 'connecting' ? 'Connecting…' : 'Not Connected');
}
async function connectWhatsApp() {
  try {
    showLoading('Starting secure WhatsApp connection…');
    await api('/api/connect', { method: 'POST', body: '{}' });
    const qrSection = document.getElementById('qrSection');
    const qrCode = document.getElementById('qrCode');
    qrCode.innerHTML = '<p>Waiting for WhatsApp QR code…</p>';
    if (qrSection) qrSection.style.display = 'block';
    let qrShown = false;
    for (let i = 0; i < 45; i++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      try {
        const qr = await api('/api/qrcode');
        if (!qrShown) {
          qrCode.innerHTML = '';
          const img = document.createElement('img');
          img.src = qr.qrCode; img.alt = 'WhatsApp link QR code'; img.width = 260; img.height = 260;
          qrCode.appendChild(img);
          qrShown = true;
        }
      } catch (_) {}
      const status = await api('/api/status');
      updateConnectionStatus(status.connected, status.state);
      if (status.connected) break;
    }
    await refreshStatus();
    if (whatsappConnected) {
      document.getElementById('qrSection').style.display = 'none';
      await loadWhatsAppGroups();
      showNotification('WhatsApp connected successfully.', 'success');
    } else showNotification('QR may have expired or WhatsApp is still connecting. Check the status and try again.', 'info');
  } catch (error) { showNotification(error.message, 'error'); }
  finally { hideLoading(); }
}
async function grantPermissions() {
  try { await loadWhatsAppGroups(); showNotification('Live groups loaded from your connected WhatsApp account.', 'success'); }
  catch (error) { showNotification(error.message, 'error'); }
}
async function loadWhatsAppGroups() {
  const data = await api('/api/groups');
  availableGroups = data.groups || [];
  displayGroups();
  return availableGroups;
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function displayGroups() {
  const list = document.getElementById('groupsList');
  if (!list) return;
  if (!availableGroups.length) { list.innerHTML = '<p class="empty-state">No WhatsApp groups found. Refresh the connection and try again.</p>'; return; }
  list.innerHTML = availableGroups.map((group, index) =>
    '<div class="group-item"><input type="checkbox" id="group_' + index + '" value="' + escapeHtml(group.id) + '">' +
    '<div class="group-info"><div class="group-name">📱 ' + escapeHtml(group.name) + '</div>' +
    '<div class="group-members">' + (Number(group.participants) || 0) + ' members</div></div></div>'
  ).join('');
}
async function testExtraction() {
  const url = document.getElementById('websiteUrl').value.trim();
  const scrapeType = document.getElementById('scrapeType').value;
  const limit = document.getElementById('dataLimit').value;
  const customSelector = document.getElementById('customSelector').value;
  if (!url) return showNotification('Please enter a website URL.', 'error');
  try {
    showLoading('Extracting live website data…');
    const result = await api('/api/scrape', { method: 'POST', body: JSON.stringify({ url, scrapeType, limit, customSelector }) });
    displayExtractedData(result.data || []);
    showNotification('Live extraction completed.', 'success');
  } catch (error) { showNotification(error.message, 'error'); }
  finally { hideLoading(); }
}
function displayExtractedData(data) {
  const preview = document.getElementById('extractedPreview');
  const content = document.getElementById('previewContent');
  content.innerHTML = (data || []).map((item, index) =>
    '<div class="preview-item"><strong>' + (index + 1) + '. ' + escapeHtml(item.title) + '</strong><br>' +
    (item.price ? '<span>Price: ' + escapeHtml(item.price) + '</span><br>' : '') +
    (item.description ? '<span>' + escapeHtml(item.description) + '</span><br>' : '') +
    '<small>' + escapeHtml(item.link || '') + '</small></div>'
  ).join('') || '<p>No matching content was found.</p>';
  preview.style.display = 'block';
}
function setupFormHandlers() {
  const form = document.getElementById('autoPostForm');
  if (!form) return;
  form.addEventListener('submit', async function(event) {
    event.preventDefault();
    if (!whatsappConnected) return showNotification('Connect WhatsApp first.', 'error');
    const selectedGroups = Array.from(document.querySelectorAll('#groupsList input:checked')).map(input => input.value);
    if (!selectedGroups.length) return showNotification('Select at least one live WhatsApp group.', 'error');
    const payload = {
      url: document.getElementById('websiteUrl').value.trim(),
      scrapeType: document.getElementById('scrapeType').value,
      customSelector: document.getElementById('customSelector').value,
      template: document.getElementById('messageTemplate').value,
      groups: selectedGroups, interval: document.getElementById('postInterval').value,
      maxPosts: document.getElementById('maxPosts').value,
      includeImages: document.getElementById('includeImages').checked,
      avoidDuplicates: document.getElementById('avoidDuplicates').checked,
      addTimestamp: document.getElementById('addTimestamp').checked
    };
    try {
      await api('/api/automations', { method: 'POST', body: JSON.stringify(payload) });
      showNotification('Automation saved on the server and queued.', 'success');
      await loadAutomations(); form.reset();
    } catch (error) { showNotification(error.message, 'error'); }
  });
}
async function loadAutomations() {
  const data = await api('/api/automations');
  activeAutomations = data.automations || [];
  displayAutomations();
}
function displayAutomations() {
  const list = document.getElementById('automationsList');
  if (!list) return;
  if (!activeAutomations.length) { list.innerHTML = '<p class="empty-state">No automations configured yet.</p>'; return; }
  list.innerHTML = activeAutomations.map(auto =>
    '<div class="automation-card"><div class="automation-info"><h4>🌐 ' + escapeHtml(auto.url) + '</h4>' +
    '<div class="automation-meta"><span>📊 Type: ' + escapeHtml(auto.scrapeType) + '</span>' +
    '<span>⏱️ Interval: ' + formatInterval(auto.interval) + '</span><span>👥 Groups: ' + auto.groups.length + '</span>' +
    '<span>📨 Sent: ' + (Number(auto.totalPosts) || 0) + '</span></div>' +
    '<span class="automation-status ' + escapeHtml(auto.status) + '">' + escapeHtml(String(auto.status).toUpperCase()) + '</span>' +
    (auto.lastError ? '<p class="error-text">Last error: ' + escapeHtml(auto.lastError) + '</p>' : '') +
    (auto.lastRunAt ? '<small>Last run: ' + escapeHtml(new Date(auto.lastRunAt).toLocaleString()) + '</small>' : '') +
    '</div><div class="automation-controls">' +
    (['active','paused'].includes(auto.status) ? '<button class="btn-small btn-pause" onclick="toggleAutomation(\'' + escapeHtml(auto.id) + '\')">' + (auto.status === 'active' ? 'Pause' : 'Resume') + '</button>' : '') +
    '<button class="btn-small btn-delete" onclick="deleteAutomation(\'' + escapeHtml(auto.id) + '\')">Delete</button></div></div>'
  ).join('');
}
function formatInterval(interval) {
  if (interval === 'instant') return 'One-time';
  const minutes = Number(interval);
  if (minutes < 60) return minutes + ' min';
  if (minutes === 1440) return 'Daily';
  return (minutes / 60) + ' hours';
}
async function toggleAutomation(id) {
  const auto = activeAutomations.find(item => item.id === id);
  if (!auto) return;
  try {
    await api('/api/automations/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ status: auto.status === 'active' ? 'paused' : 'active' }) });
    await loadAutomations(); showNotification('Automation status updated.', 'success');
  } catch (error) { showNotification(error.message, 'error'); }
}
async function deleteAutomation(id) {
  if (!confirm('Delete this automation permanently?')) return;
  try {
    await api('/api/automations/' + encodeURIComponent(id), { method: 'DELETE' });
    await loadAutomations(); showNotification('Automation deleted.', 'success');
  } catch (error) { showNotification(error.message, 'error'); }
}
function showNotification(message, type = 'info') {
  const colors = { success: '#25D366', error: '#dc3545', info: '#667eea' };
  const notification = document.createElement('div');
  notification.style.cssText = 'position:fixed;top:20px;right:20px;background:' + (colors[type] || colors.info) + ';color:white;padding:15px 25px;border-radius:10px;z-index:10000;max-width:340px;box-shadow:0 5px 20px rgba(0,0,0,.3)';
  notification.textContent = message; document.body.appendChild(notification);
  setTimeout(() => notification.remove(), 4500);
}
function showLoading(message) {
  hideLoading();
  const loader = document.createElement('div');
  loader.id = 'globalLoader';
  loader.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;z-index:9999;color:white;font-size:1.1em';
  const text = document.createElement('div'); text.textContent = '⏳ ' + message; loader.appendChild(text);
  document.body.appendChild(loader);
}
function hideLoading() { document.getElementById('globalLoader')?.remove(); }

async function sendManualMessage() {
  const message = document.getElementById('manualMessage').value.trim();
  const mediaUrl = document.getElementById('manualMediaUrl').value.trim();
  const groups = Array.from(document.querySelectorAll('#groupsList input:checked')).map(input => input.value);
  if (!message) return showNotification('Write a message first.', 'error');
  if (!groups.length) return showNotification('Select at least one WhatsApp group.', 'error');
  if (!confirm('Send this message to ' + groups.length + ' selected group(s)?')) return;
  try {
    showLoading('Sending message to selected groups…');
    const result = await api('/api/send', { method: 'POST', body: JSON.stringify({ groups, message, mediaUrl: mediaUrl || null }) });
    showNotification('Message sent to ' + result.sent + ' group(s).', 'success');
    document.getElementById('manualMessage').value = '';
  } catch (error) { showNotification(error.message, 'error'); }
  finally { hideLoading(); }
}
async function disconnectWhatsApp() {
  if (!confirm('Disconnect this WhatsApp Web session from the server?')) return;
  try {
    await api('/api/disconnect', { method: 'POST', body: '{}' });
    whatsappConnected = false; availableGroups = []; displayGroups();
    updateConnectionStatus(false, 'disconnected');
    document.getElementById('qrSection').style.display = 'block';
    showNotification('WhatsApp disconnected.', 'success');
  } catch (error) { showNotification(error.message, 'error'); }
}
