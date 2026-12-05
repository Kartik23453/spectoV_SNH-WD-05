/**
 * Local chrome.storage wrapper for extension settings and run logs.
 * Never logs or exposes raw API keys.
 */

import { AGENT_STATUS, DEFAULT_CONFIG } from '../shared/constants.js';

const KEYS = {
  API_KEY: 'wio_gemini_api_key',
  GEMINI_MODEL: 'wio_gemini_model',
  OLLAMA_HOST: 'wio_ollama_host',
  WORKER_MODEL: 'wio_worker_model',
  RUN_STATE: 'wio_run_state',
};

function hasChromeStorage() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
}

export async function getSettings() {
  if (!hasChromeStorage()) {
    return {
      geminiApiKey: '',
      geminiModel: DEFAULT_CONFIG.geminiModel,
      ollamaHost: DEFAULT_CONFIG.ollamaHost,
      workerModel: DEFAULT_CONFIG.workerModel,
    };
  }
  const data = await chrome.storage.local.get([
    KEYS.API_KEY,
    KEYS.GEMINI_MODEL,
    KEYS.OLLAMA_HOST,
    KEYS.WORKER_MODEL,
  ]);
  return {
    geminiApiKey: String(data[KEYS.API_KEY] || '').trim(),
    geminiModel: String(data[KEYS.GEMINI_MODEL] || DEFAULT_CONFIG.geminiModel).trim(),
    ollamaHost: String(data[KEYS.OLLAMA_HOST] || DEFAULT_CONFIG.ollamaHost)
      .trim()
      .replace(/\/+$/, ''),
    workerModel: String(data[KEYS.WORKER_MODEL] || DEFAULT_CONFIG.workerModel).trim(),
  };
}

export async function getPublicSettings() {
  const s = await getSettings();
  const keyLen = s.geminiApiKey.length;
  return {
    hasApiKey: keyLen > 0,
    apiKeyHint: keyLen >= 8 ? `••••${s.geminiApiKey.slice(-4)}` : keyLen > 0 ? '••••' : '',
    geminiModel: s.geminiModel,
    ollamaHost: s.ollamaHost,
    workerModel: s.workerModel,
  };
}

export async function saveGeminiApiKey(rawKey) {
  const clean = String(rawKey || '').trim();
  if (!clean) {
    throw new Error('API key cannot be empty. Use Clear to remove the stored key.');
  }
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [KEYS.API_KEY]: clean });
  }
  return getPublicSettings();
}

export async function clearGeminiApiKey() {
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(KEYS.API_KEY);
  }
  return getPublicSettings();
}

export async function saveConnectionSettings({ ollamaHost, workerModel, geminiModel }) {
  const updates = {};
  if (typeof ollamaHost === 'string' && ollamaHost.trim()) {
    updates[KEYS.OLLAMA_HOST] = ollamaHost.trim().replace(/\/+$/, '');
  }
  if (typeof workerModel === 'string' && workerModel.trim()) {
    updates[KEYS.WORKER_MODEL] = workerModel.trim();
  }
  if (typeof geminiModel === 'string' && geminiModel.trim()) {
    updates[KEYS.GEMINI_MODEL] = geminiModel.trim();
  }
  if (hasChromeStorage() && Object.keys(updates).length > 0) {
    await chrome.storage.local.set(updates);
  }
  return getPublicSettings();
}

export function createInitialRunState() {
  return {
    runId: null,
    status: AGENT_STATUS.IDLE,
    instruction: '',
    tabId: null,
    step: 0,
    maxSteps: DEFAULT_CONFIG.maxSteps,
    errorMessage: '',
    pendingConfirmation: null,
    logs: [],
  };
}

export async function loadRunState() {
  if (!hasChromeStorage()) return createInitialRunState();
  const res = await chrome.storage.local.get(KEYS.RUN_STATE);
  return res[KEYS.RUN_STATE] || createInitialRunState();
}

export async function saveRunState(state) {
  if (!hasChromeStorage()) return;
  await chrome.storage.local.set({ [KEYS.RUN_STATE]: state });
}
