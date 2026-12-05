/**
 * Structured output schemas, JSON parsing, and prompt-injection isolation helpers.
 */

export const GEMINI_ACTION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    action: {
      type: 'STRING',
      enum: ['click', 'fill', 'select', 'submit', 'scroll', 'download', 'navigate', 'done', 'need_user'],
      description:
        'Single concrete browser action next (use submit to press Enter/submit a form, or fill with press_enter=true for search boxes), or done/need_user.',
    },
    target_ref: {
      type: 'STRING',
      description: 'Element ref like e12 from the shortlisted DOM elements, or empty string if none.',
    },
    value: {
      type: 'STRING',
      description: 'Text to type for fill, option text/value for select, down/up for scroll, or URL for navigate.',
    },
    press_enter: {
      type: 'BOOLEAN',
      description: 'Set true on fill (e.g. search bar) to press Enter and submit immediately after typing.',
    },
    form_fields: {
      type: 'ARRAY',
      description: 'Optional list of form fields to fill prior to clicking submit.',
      items: {
        type: 'OBJECT',
        properties: {
          ref: { type: 'STRING' },
          value: { type: 'STRING' },
        },
        required: ['ref', 'value'],
      },
    },
    requires_confirmation: {
      type: 'BOOLEAN',
      description: 'True if the action sends messages/emails, makes purchases, deletes data, uploads files, or is irreversible.',
    },
    confirmation_reason: {
      type: 'STRING',
      description: 'Short explanation when requires_confirmation or need_user is true.',
    },
    expected_outcome: {
      type: 'STRING',
      description: 'Expected webpage change used to verify whether the action succeeded.',
    },
    explanation: {
      type: 'STRING',
      description: 'Clear 1-sentence human-readable summary of this step for the side-panel log.',
    },
    task_completed_verified: {
      type: 'BOOLEAN',
      description: 'True only when the current webpage observation proves the user goal is already complete.',
    },
  },
  required: [
    'action',
    'target_ref',
    'value',
    'requires_confirmation',
    'expected_outcome',
    'explanation',
    'task_completed_verified',
  ],
};

/**
 * Fence untrusted DOM text to prevent webpages from injecting instructions into model prompts.
 */
export function wrapUntrustedWebData(label, rawText) {
  const safeText = String(rawText ?? '')
    .replace(/<\/?UNTRUSTED_WEBPAGE_DATA[^>]*>/gi, '[STRIPPED_TAG]')
    .trim();
  return `<UNTRUSTED_WEBPAGE_DATA label="${String(label).replace(/"/g, '')}">\n${safeText}\n</UNTRUSTED_WEBPAGE_DATA>`;
}

/**
 * Parse JSON safely from LLM responses without ever executing code.
 */
export function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      const parsed = JSON.parse(match[0]);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
}
