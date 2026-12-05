/**
 * Action safety guards, loop prevention, and sensitive-action confirmation classifier.
 * Loop/no-effect guard structure adapted conceptually from Nanobrowser (Apache-2.0) src/agent/guards.ts.
 */

import { SENSITIVE_ACTION_PATTERNS, SENSITIVE_INPUT_TYPES } from '../shared/constants.js';

export const REPEAT_WINDOW = 6;
export const REPEAT_LIMIT = 3;
export const NO_EFFECT_NUDGE = 2;
export const NO_EFFECT_STOP = 3;
export const ERROR_STOP = 4;

const ALLOWED_ACTIONS = new Set([
  'click',
  'fill',
  'select',
  'submit',
  'scroll',
  'download',
  'navigate',
  'done',
  'need_user',
]);

export function validateGeminiDecision(decision) {
  if (!decision || typeof decision !== 'object') {
    return { valid: false, reason: 'Decision payload is not an object.' };
  }
  const action = String(decision.action || '').trim();
  if (!ALLOWED_ACTIONS.has(action)) {
    return { valid: false, reason: `Unsupported action "${action}".` };
  }
  if (action === 'navigate') {
    const rawUrl = String(decision.value || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      return {
        valid: false,
        reason: `Blocked unsafe navigation URL "${rawUrl}". Only http/https URLs are permitted.`,
      };
    }
  }
  return { valid: true, action };
}

export function assessSensitiveAction(decision, targetElem) {
  if (decision?.requires_confirmation) {
    return {
      needsConfirmation: true,
      reason:
        String(decision.confirmation_reason || '').trim() ||
        'Agent flagged this action as sensitive or irreversible.',
    };
  }

  const action = String(decision?.action || '');
  if (action === 'done' || action === 'scroll' || action === 'need_user') {
    return { needsConfirmation: false, reason: '' };
  }

  if (targetElem && SENSITIVE_INPUT_TYPES.has(String(targetElem.inputType || '').toLowerCase())) {
    return {
      needsConfirmation: true,
      reason: `Interacting with a ${targetElem.inputType} field requires explicit user approval.`,
    };
  }

  const combinedText = [
    targetElem?.text,
    targetElem?.ariaLabel,
    targetElem?.title,
    targetElem?.name,
    targetElem?.href,
    decision?.explanation,
  ]
    .filter(Boolean)
    .join(' ');

  for (const pat of SENSITIVE_ACTION_PATTERNS) {
    const m = combinedText.match(pat);
    if (m) {
      return {
        needsConfirmation: true,
        reason: `Action appears sensitive (matched "${m[0]}"). Confirm before proceeding.`,
      };
    }
  }

  return { needsConfirmation: false, reason: '' };
}

export class ActionGuards {
  constructor() {
    this.recentSignatures = [];
    this.errorsInRow = 0;
    this.noEffectByTarget = {};
  }

  record(action, targetRef, value, { ok, hadEffect }) {
    const sig = `${action}:${targetRef || ''}:${String(value || '').slice(0, 40)}:${ok ? (hadEffect ? 'changed' : 'no_effect') : 'error'}`;
    this.recentSignatures = [...this.recentSignatures, sig].slice(-REPEAT_WINDOW);

    if (!ok) {
      this.errorsInRow += 1;
      if (this.errorsInRow >= ERROR_STOP) {
        return { stop: `Stopped after ${this.errorsInRow} consecutive execution errors.` };
      }
      return { nudge: 'Previous action failed; choose an alternative visible control or recheck target ref.' };
    }

    this.errorsInRow = 0;

    if (!hadEffect && ['click', 'fill', 'select', 'submit', 'download'].includes(action)) {
      const key = `${action}:${targetRef || 'page'}`;
      const count = (this.noEffectByTarget[key] || 0) + 1;
      this.noEffectByTarget[key] = count;
      if (count >= NO_EFFECT_STOP) {
        return {
          stop: `Stopped because "${action}" on "${targetRef}" had no observable effect ${count} times.`,
        };
      }
      if (count >= NO_EFFECT_NUDGE) {
        return {
          nudge: `"${action}" on "${targetRef}" produced no additional DOM or URL change. Check RECENT ACTION HISTORY and PAGE TEXT DIGEST: if the goal is already complete, return action="done" with task_completed_verified=true; otherwise pick a different control.`,
        };
      }
    }

    const repeats = this.recentSignatures.filter(s => s === sig).length;
    if (repeats >= REPEAT_LIMIT) {
      return {
        stop: `Stopped after repeating the identical step (${sig}) ${repeats} times.`,
      };
    }

    return {};
  }
}
