/**
 * WebIntentOS Side Panel UI controller.
 * Communicates with the MV3 background service worker and handles explicit user gestures
 * (Start, Stop, API key management, optional tab-origin permission requests, and confirmations).
 */

import { AGENT_STATUS, STATUS_LABELS } from '../shared/constants.js';

const el = {
  statusBadge: document.getElementById('status-badge'),
  activeTabLabel: document.getElementById('active-tab-label'),
  errorBanner: document.getElementById('error-banner'),
  errorMessage: document.getElementById('error-message'),
  dismissErrorBtn: document.getElementById('dismiss-error-btn'),
  confirmationCard: document.getElementById('confirmation-card'),
  confirmationReason: document.getElementById('confirmation-reason'),
  confirmationDetails: document.getElementById('confirmation-details'),
  confirmActionBtn: document.getElementById('confirm-action-btn'),
  cancelActionBtn: document.getElementById('cancel-action-btn'),
  instructionInput: document.getElementById('instruction-input'),
  stepCounter: document.getElementById('step-counter'),
  startBtn: document.getElementById('start-btn'),
  stopBtn: document.getElementById('stop-btn'),
  toggleSettingsBtn: document.getElementById('toggle-settings-btn'),
  settingsDrawer: document.getElementById('settings-drawer'),
  keyStatusPill: document.getElementById('key-status-pill'),
  ollamaStatusPill: document.getElementById('ollama-status-pill'),
  apiKeyInput: document.getElementById('api-key-input'),
  saveKeyBtn: document.getElementById('save-key-btn'),
  clearKeyBtn: document.getElementById('clear-key-btn'),
  ollamaHostInput: document.getElementById('ollama-host-input'),
  workerModelInput: document.getElementById('worker-model-input'),
  geminiModelInput: document.getElementById('gemini-model-input'),
  saveConnBtn: document.getElementById('save-conn-btn'),
  checkOllamaBtn: document.getElementById('check-ollama-btn'),
  checkGeminiBtn: document.getElementById('check-gemini-btn'),
  activityLog: document.getElementById('activity-log'),
  clearLogBtn: document.getElementById('clear-log-btn'),
};

function sendMsg(payload) {
  return chrome.runtime.sendMessage(payload);
}

function showError(msg) {
  el.errorMessage.textContent = msg;
  el.errorBanner.classList.remove('hidden');
}

function hideError() {
  el.errorBanner.classList.add('hidden');
  el.errorMessage.textContent = '';
}

function renderPublicSettings(pub) {
  if (pub.hasApiKey) {
    el.keyStatusPill.textContent = `SAVED (${pub.apiKeyHint})`;
    el.keyStatusPill.className = 'mono-tag ok';
  } else {
    el.keyStatusPill.textContent = 'NOT SET';
    el.keyStatusPill.className = 'mono-tag bad';
  }
  el.ollamaHostInput.value = pub.ollamaHost;
  el.workerModelInput.value = pub.workerModel;
  el.geminiModelInput.value = pub.geminiModel;
}

function renderRunState(state) {
  const status = state.status || AGENT_STATUS.IDLE;
  el.statusBadge.textContent = STATUS_LABELS[status] || status.toUpperCase();
  el.statusBadge.className = `status-pill status-${status}`;

  el.stepCounter.textContent = `STEP ${state.step || 0} / ${state.maxSteps || 12}`;

  const active =
    status === AGENT_STATUS.THINKING ||
    status === AGENT_STATUS.NAVIGATING ||
    status === AGENT_STATUS.EXECUTING ||
    status === AGENT_STATUS.WAITING_CONFIRMATION;

  el.startBtn.disabled = active;
  el.stopBtn.disabled = !active;

  if (status === AGENT_STATUS.WAITING_CONFIRMATION && state.pendingConfirmation) {
    el.confirmationReason.textContent = state.pendingConfirmation.reason || 'Sensitive action requires confirmation.';
    el.confirmationDetails.textContent = `${state.pendingConfirmation.action.toUpperCase()} target=${
      state.pendingConfirmation.targetLabel || state.pendingConfirmation.targetRef || '(page)'
    }${state.pendingConfirmation.value ? ` value="${state.pendingConfirmation.value}"` : ''}`;
    el.confirmationCard.classList.remove('hidden');
  } else {
    el.confirmationCard.classList.add('hidden');
  }

  if (state.errorMessage) {
    showError(state.errorMessage);
  }

  renderLogs(state.logs || []);
}

function renderLogs(logs) {
  if (!logs.length) {
    el.activityLog.innerHTML =
      '<div class="log-empty">Enter an instruction and click Start Navigation to inspect this tab using EXP6 hierarchical retrieval.</div>';
    return;
  }
  el.activityLog.innerHTML = '';
  for (const entry of logs) {
    const div = document.createElement('div');
    div.className = `log-entry level-${entry.level || 'info'}`;

    const meta = document.createElement('div');
    meta.className = 'log-meta';
    const stageSpan = document.createElement('span');
    stageSpan.textContent = `[${entry.stage || 'AGENT'}]`;
    const timeSpan = document.createElement('span');
    timeSpan.textContent = entry.time || '';
    meta.append(stageSpan, timeSpan);

    const msg = document.createElement('div');
    msg.className = 'log-msg';
    msg.textContent = entry.message || '';

    div.append(meta, msg);
    el.activityLog.appendChild(div);
  }
  el.activityLog.scrollTop = el.activityLog.scrollHeight;
}

function getTabUrl(tab) {
  return tab?.url || tab?.pendingUrl || '';
}

function isHttpUrl(url) {
  return /^https?:\/\//i.test(url || '');
}

async function resolveTargetTab() {
  const [currentActive] = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentActiveUrl = getTabUrl(currentActive);
  if (currentActive?.id && currentActiveUrl && !currentActiveUrl.startsWith('chrome-extension://')) {
    return currentActive;
  }

  // Sidepanel opened in its own tab (pop-out / test runner) -> prefer an http(s) tab in the same window
  const currentTabs = await chrome.tabs.query({ currentWindow: true });
  const currentHttp = currentTabs.find(t => isHttpUrl(getTabUrl(t)));
  if (currentHttp?.id) return currentHttp;

  // Fallback for undocked DevTools / standalone window -> look in normal browser windows
  const normalActiveTabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
  const normalActiveHttp = normalActiveTabs.find(t => isHttpUrl(getTabUrl(t)));
  if (normalActiveHttp?.id) return normalActiveHttp;

  const normalActiveNonExt = normalActiveTabs.find(
    t => t?.id && !getTabUrl(t).startsWith('chrome-extension://'),
  );
  if (normalActiveNonExt?.id) return normalActiveNonExt;

  const [lastFocused] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return currentActive || lastFocused || null;
}

async function refreshActiveTabLabel() {
  try {
    const tab = await resolveTargetTab();
    if (tab?.id) {
      const tabUrl = getTabUrl(tab);
      el.activeTabLabel.textContent = tabUrl
        ? tab.title
          ? `${tab.title} — ${tabUrl}`
          : tabUrl
        : tab.title || 'Active browser tab';
      return tab;
    }
    el.activeTabLabel.textContent = 'No accessible tab detected';
  } catch {
    el.activeTabLabel.textContent = 'Unable to read active tab';
  }
  return null;
}

async function ensureOriginPermissionIfHttp(tab) {
  let tabUrl = getTabUrl(tab);
  if (!tabUrl && tab?.id) {
    const freshTab = await chrome.tabs.get(tab.id).catch(() => null);
    tabUrl = getTabUrl(freshTab);
  }
  if (!tabUrl) return true;
  let origin;
  try {
    const parsed = new URL(tabUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported page URL scheme (${parsed.protocol}). Open a regular http/https webpage first.`);
    }
    origin = `${parsed.origin}/*`;
  } catch (err) {
    showError(err.message);
    return false;
  }

  try {
    const reqOrigins = [];
    const reqPerms = [];
    const alreadyOrigin = await chrome.permissions.contains({ origins: [origin] });
    if (!alreadyOrigin) reqOrigins.push(origin);

    if (/\b(download|pdf|save)\b/i.test(el.instructionInput.value || '')) {
      const hasDl = await chrome.permissions.contains({ permissions: ['downloads'] });
      if (!hasDl) reqPerms.push('downloads');
    }

    if (reqOrigins.length > 0 || reqPerms.length > 0) {
      const granted = await chrome.permissions.request({
        ...(reqOrigins.length > 0 ? { origins: reqOrigins } : {}),
        ...(reqPerms.length > 0 ? { permissions: reqPerms } : {}),
      });
      if (!granted && reqOrigins.length > 0) {
        const hasOriginNow = await chrome.permissions.contains({ origins: [origin] }).catch(() => false);
        if (!hasOriginNow) {
          showError(
            `Site access permission for ${origin} was declined. Click Start again and allow site access when prompted.`,
          );
          return false;
        }
      }
    }
  } catch {
    // Proceed cleanly; activeTab and native <a download> click handle fallback
  }
  return true;
}

async function checkOllamaAndDisplay() {
  el.ollamaStatusPill.textContent = 'CHECKING...';
  el.ollamaStatusPill.className = 'mono-tag';
  const res = await sendMsg({ type: 'WIO_CHECK_OLLAMA' });
  if (res?.ok) {
    el.ollamaStatusPill.textContent = `READY (${res.model})`;
    el.ollamaStatusPill.className = 'mono-tag ok';
    hideError();
  } else {
    el.ollamaStatusPill.textContent = res?.code === 'OLLAMA_CORS_403' ? 'CORS 403' : 'UNAVAILABLE';
    el.ollamaStatusPill.className = 'mono-tag bad';
    showError(res?.error || 'Ollama check failed.');
  }
}

async function init() {
  const pubRes = await sendMsg({ type: 'WIO_GET_PUBLIC_SETTINGS' });
  if (pubRes?.ok) {
    renderPublicSettings(pubRes.settings);
    if (pubRes.settings.hasApiKey) {
      el.settingsDrawer.classList.add('collapsed');
    }
  }

  const stateRes = await sendMsg({ type: 'WIO_GET_STATE' });
  if (stateRes?.ok) renderRunState(stateRes.state);

  await refreshActiveTabLabel();
  void checkOllamaAndDisplay();
}

// Listen for live state updates pushed from background worker
chrome.runtime.onMessage.addListener(msg => {
  if (msg?.type === 'WIO_STATE_UPDATE' && msg.state) {
    renderRunState(msg.state);
  }
});

chrome.tabs.onActivated.addListener(() => void refreshActiveTabLabel());
chrome.tabs.onUpdated.addListener((_tabId, info) => {
  if (info.url || info.status === 'complete') void refreshActiveTabLabel();
});

// Event Listeners
el.dismissErrorBtn.addEventListener('click', hideError);

el.toggleSettingsBtn.addEventListener('click', () => {
  el.settingsDrawer.classList.toggle('collapsed');
});

el.saveKeyBtn.addEventListener('click', async () => {
  const val = el.apiKeyInput.value.trim();
  if (!val) {
    showError('Paste a Gemini API key before clicking Save.');
    return;
  }
  const res = await sendMsg({ type: 'WIO_SAVE_API_KEY', apiKey: val });
  el.apiKeyInput.value = '';
  if (res?.ok) {
    renderPublicSettings(res.settings);
    hideError();
  } else {
    showError(res?.error || 'Failed to save API key.');
  }
});

el.clearKeyBtn.addEventListener('click', async () => {
  const res = await sendMsg({ type: 'WIO_CLEAR_API_KEY' });
  el.apiKeyInput.value = '';
  if (res?.ok) renderPublicSettings(res.settings);
});

el.saveConnBtn.addEventListener('click', async () => {
  const res = await sendMsg({
    type: 'WIO_SAVE_CONNECTION',
    ollamaHost: el.ollamaHostInput.value,
    workerModel: el.workerModelInput.value,
    geminiModel: el.geminiModelInput.value,
  });
  if (res?.ok) {
    renderPublicSettings(res.settings);
    await checkOllamaAndDisplay();
  }
});

el.checkOllamaBtn.addEventListener('click', checkOllamaAndDisplay);

el.checkGeminiBtn.addEventListener('click', async () => {
  const res = await sendMsg({ type: 'WIO_TEST_GEMINI_KEY' });
  if (res?.ok) {
    hideError();
    el.keyStatusPill.textContent = `VERIFIED (${res.model})`;
    el.keyStatusPill.className = 'mono-tag ok';
  } else {
    showError(res?.error || 'Gemini API key verification failed.');
  }
});

el.startBtn.addEventListener('click', async () => {
  hideError();
  const instruction = el.instructionInput.value.trim();
  if (!instruction) {
    showError('Please enter a natural-language navigation instruction first.');
    return;
  }
  const tab = await refreshActiveTabLabel();
  if (!tab?.id) {
    showError('No active browser tab found.');
    return;
  }
  const allowed = await ensureOriginPermissionIfHttp(tab);
  if (!allowed) return;

  const res = await sendMsg({
    type: 'WIO_START_TASK',
    instruction,
    tabId: tab.id,
  });
  if (!res?.ok) {
    showError(res?.error || 'Could not start task.');
  }
});

el.stopBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'WIO_STOP_TASK' });
});

el.confirmActionBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'WIO_CONFIRM_ACTION', approved: true });
});

el.cancelActionBtn.addEventListener('click', async () => {
  await sendMsg({ type: 'WIO_CONFIRM_ACTION', approved: false });
});

el.clearLogBtn.addEventListener('click', async () => {
  const res = await sendMsg({ type: 'WIO_CLEAR_LOG' });
  if (res?.ok) renderRunState(res.state);
});

void init();
