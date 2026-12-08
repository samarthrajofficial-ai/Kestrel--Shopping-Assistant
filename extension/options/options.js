/**
 * Kestrel Options Controller
 * Loads and saves user preferences, toggles scrubbing, and allows clearing local data.
 */

document.addEventListener('DOMContentLoaded', async () => {
  const backendInput = document.getElementById('backend-url-input');
  const piiToggle = document.getElementById('toggle-pii');
  const optoutToggle = document.getElementById('toggle-optout-trends');
  const expirySelect = document.getElementById('goal-expiry-select');
  const saveBtn = document.getElementById('btn-save-settings');
  const statusEl = document.getElementById('save-status');
  const viewDataBtn = document.getElementById('btn-view-data');
  const clearDataBtn = document.getElementById('btn-clear-data');
  const dataInspector = document.getElementById('data-inspector');

  // Load existing settings (single unlocked tier)
  const data = await chrome.storage.local.get(['kestrel_settings', 'kestrel_live_lab_settings']);
  const settings = data.kestrel_settings || data.kestrel_live_lab_settings || {};

  backendInput.value = settings.backendUrl || 'http://127.0.0.1:8000';
  piiToggle.checked = settings.piiScrubbingEnabled !== false;
  optoutToggle.checked = settings.optOutTrends !== false;
  expirySelect.value = settings.goalExpiryDays || '30';

  const testConnBtn = document.getElementById('btn-test-connection');
  const connStatusEl = document.getElementById('connection-status');

  testConnBtn?.addEventListener('click', async () => {
    const url = backendInput.value.trim().replace(/\/$/, '');
    if (connStatusEl) {
      connStatusEl.style.color = '#3b82f6';
      connStatusEl.innerText = 'Connecting to server...';
    }
    try {
      const resp = await fetch(`${url}/health`, { method: 'GET' });
      if (resp.ok) {
        const data = await resp.json();
        if (connStatusEl) {
          connStatusEl.style.color = '#10b981';
          connStatusEl.innerText = `✓ Connected successfully! (Version: ${data.version || '1.0.0'})`;
        }
      } else {
        if (connStatusEl) {
          connStatusEl.style.color = '#ef4444';
          connStatusEl.innerText = `✕ Server responded with status ${resp.status}`;
        }
      }
    } catch (e) {
      if (connStatusEl) {
        connStatusEl.style.color = '#ef4444';
        connStatusEl.innerText = `✕ Connection failed: ${e.message}. Check URL or verify server is active.`;
      }
    }
  });

  // Save Settings
  saveBtn.addEventListener('click', async () => {
    const updated = {
      backendUrl: backendInput.value.trim().replace(/\/$/, ''),
      piiScrubbingEnabled: piiToggle.checked,
      optOutTrends: optoutToggle.checked,
      goalExpiryDays: parseInt(expirySelect.value, 10),
      notificationsEnabled: true
    };

    await chrome.storage.local.set({
      'kestrel_settings': updated,
      'kestrel_live_lab_settings': updated
    });
    statusEl.innerText = '✓ Settings saved successfully';
    setTimeout(() => { statusEl.innerText = ''; }, 2500);
  });

  // View stored data
  viewDataBtn.addEventListener('click', async () => {
    const allData = await chrome.storage.local.get(null);
    dataInspector.classList.remove('hidden');
    dataInspector.innerText = JSON.stringify(allData, null, 2);
  });

  // Clear all data
  clearDataBtn.addEventListener('click', async () => {
    if (confirm('Are you sure you want to delete all saved goals, watched products, and purchase records?')) {
      await chrome.storage.local.clear();
      dataInspector.classList.add('hidden');
      alert('All Kestrel local data has been purged.');
    }
  });
});
