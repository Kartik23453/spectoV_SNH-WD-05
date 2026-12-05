/**
 * Local Ollama HTTP client for SmolLM2 1.7B EXP6 retrieval stages.
 * Works on CPU-only systems and detects extension CORS (403) clearly.
 */

import { safeJsonParse } from '../shared/schema.js';

export class OllamaError extends Error {
  constructor(message, code = 'OLLAMA_ERROR') {
    super(message);
    this.name = 'OllamaError';
    this.code = code;
  }
}

export function modelMatches(installedNames, targetModel) {
  const target = String(targetModel || '').trim();
  if (!target) return false;
  if (installedNames.includes(target)) return true;
  if (!target.includes(':')) {
    return installedNames.some(name => name.startsWith(`${target}:`));
  }
  return false;
}

export async function checkOllamaHealth(ollamaHost, workerModel, fetchImpl = fetch) {
  const host = String(ollamaHost || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  let resp;
  try {
    resp = await fetchImpl(`${host}/api/tags`, { method: 'GET' });
  } catch (err) {
    throw new OllamaError(
      `Cannot connect to Ollama at ${host}. Ensure Ollama is installed and running locally ` +
        `(Windows PowerShell: $env:OLLAMA_ORIGINS="chrome-extension://*"; ollama serve). Details: ${err?.message || err}`,
      'OLLAMA_OFFLINE',
    );
  }

  if (resp.status === 403) {
    throw new OllamaError(
      `Ollama rejected the browser extension request (HTTP 403 CORS). Restart Ollama with ` +
        `OLLAMA_ORIGINS="chrome-extension://*" (or use scripts/start_ollama_cors.ps1).`,
      'OLLAMA_CORS_403',
    );
  }
  if (!resp.ok) {
    throw new OllamaError(`Ollama health check failed with HTTP ${resp.status}.`, 'OLLAMA_HTTP_ERROR');
  }

  const data = await resp.json();
  const models = Array.isArray(data?.models) ? data.models.map(m => String(m.name || '')) : [];
  if (!modelMatches(models, workerModel)) {
    throw new OllamaError(
      `Local model "${workerModel}" is not installed in Ollama. ` +
        `Available: [${models.join(', ') || 'none'}]. Install it with: ollama pull ${workerModel}`,
      'OLLAMA_MODEL_MISSING',
    );
  }
  return { ok: true, host, model: workerModel, installedModels: models };
}

export async function callOllamaJson({
  ollamaHost,
  workerModel,
  system,
  prompt,
  signal,
  numPredict = 180,
  numCtx = 4096,
  fetchImpl = fetch,
}) {
  const host = String(ollamaHost || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const payload = {
    model: workerModel,
    stream: false,
    format: 'json',
    options: {
      temperature: 0.0,
      num_ctx: numCtx,
      num_predict: numPredict,
    },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
  };

  let resp;
  try {
    resp = await fetchImpl(`${host}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new OllamaError('Task stopped during local Ollama inference.', 'ABORTED');
    }
    throw new OllamaError(
      `Lost connection to Ollama at ${host}: ${err?.message || err}`,
      'OLLAMA_OFFLINE',
    );
  }

  if (resp.status === 403) {
    throw new OllamaError(
      'Ollama blocked request (HTTP 403 CORS). Set OLLAMA_ORIGINS="chrome-extension://*" and restart Ollama.',
      'OLLAMA_CORS_403',
    );
  }
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new OllamaError(`Ollama error HTTP ${resp.status}: ${errBody.slice(0, 200)}`, 'OLLAMA_HTTP_ERROR');
  }

  const data = await resp.json();
  const rawText = String(data?.message?.content || '');
  return {
    parsed: safeJsonParse(rawText),
    rawText,
    promptTokens: typeof data?.prompt_eval_count === 'number' ? data.prompt_eval_count : null,
    completionTokens: typeof data?.eval_count === 'number' ? data.eval_count : null,
  };
}
