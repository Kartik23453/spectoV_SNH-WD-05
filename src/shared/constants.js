/**
 * Shared constants for WebIntentOS MV3 extension (SNH-WD-05).
 */

export const AGENT_STATUS = Object.freeze({
  IDLE: 'idle',
  THINKING: 'thinking',
  NAVIGATING: 'navigating',
  EXECUTING: 'executing',
  WAITING_CONFIRMATION: 'waiting_confirmation',
  COMPLETED: 'completed',
  STOPPED: 'stopped',
  ERROR: 'error',
});

export const STATUS_LABELS = Object.freeze({
  [AGENT_STATUS.IDLE]: 'IDLE',
  [AGENT_STATUS.THINKING]: 'THINKING',
  [AGENT_STATUS.NAVIGATING]: 'NAVIGATING',
  [AGENT_STATUS.EXECUTING]: 'EXECUTING',
  [AGENT_STATUS.WAITING_CONFIRMATION]: 'WAITING FOR CONFIRMATION',
  [AGENT_STATUS.COMPLETED]: 'COMPLETED',
  [AGENT_STATUS.STOPPED]: 'STOPPED',
  [AGENT_STATUS.ERROR]: 'ERROR',
});

export const DEFAULT_CONFIG = Object.freeze({
  ollamaHost: 'http://127.0.0.1:11434',
  workerModel: 'smollm2:1.7b',
  geminiModel: 'gemini-3.5-flash-lite',
  maxSteps: 12,
});

export const SENSITIVE_ACTION_PATTERNS = [
  /\b(buy|purchase|checkout|pay\s*now|place\s*order|confirm\s*order|complete\s*payment|subscribe|donate)\b/i,
  /\b(send\s*(email|message|mail|reply)?|post\s*comment|publish|tweet|submit\s*application)\b/i,
  /\b(delete|remove|erase|destroy|deactivate|close\s*account|terminate|revoke)\b/i,
  /\b(upload|attach\s*file|transfer\s*funds|wire\s*transfer)\b/i,
];

export const SENSITIVE_INPUT_TYPES = new Set(['file', 'password']);
