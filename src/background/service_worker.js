/**
 * WebIntentOS MV3 Service Worker.
 * Orchestrates EXP6 hierarchical DOM retrieval (SmolLM2 1.7B via Ollama + Gemini REST API)
 * and executes verified active-tab actions using chrome.scripting + chrome.downloads.
 *
 * Listener registration stays strictly synchronous at worker startup (MV3 requirement).
 */

import { executeActionInPage } from '../content/dom_action_executor.js';
import { extractDomHierarchyInPage } from '../content/dom_hierarchy_extractor.js';
import { AGENT_STATUS, DEFAULT_CONFIG } from '../shared/constants.js';
import { wrapUntrustedWebData } from '../shared/schema.js';
import { ActionGuards, assessSensitiveAction, validateGeminiDecision } from './action_guards.js';
import { runExp6HierarchicalRetrieval } from './exp6_retriever.js';
import { callGeminiActionDecision, testGeminiApiKey } from './gemini_client.js';
import { checkOllamaHealth } from './ollama_client.js';
import {
  clearGeminiApiKey,
  createInitialRunState,
  getPublicSettings,
  getSettings,
  loadRunState,
  saveConnectionSettings,
  saveGeminiApiKey,
  saveRunState,
} from './storage.js';

let activeAbortController = null;
let activeConfirmationResolver = null;
let downloadEventsCount = 0;

function nowTimeLabel() {
  return new Date().toLocaleTimeString([], { hour12: false });
}

// Synchronous MV3 listener registrations
chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

if (chrome.sidePanel?.setPanelBehavior) {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

if (chrome.downloads?.onCreated) {
  chrome.downloads.onCreated.addListener(() => {
    downloadEventsCount += 1;
  });
}

async function broadcastRunState(state) {
  await saveRunState(state);
  try {
    await chrome.runtime.sendMessage({ type: 'WIO_STATE_UPDATE', state });
  } catch {
    // Side panel may be temporarily closed; state remains persisted in storage
  }
}

async function appendLog(state, stage, message, level = 'info') {
  state.logs = [
    ...state.logs.slice(-60),
    { stage, message, level, time: nowTimeLabel() },
  ];
  await broadcastRunState(state);
}

function waitForTabSettled(tabId, timeoutMs = 8000) {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    }, timeoutMs);

    function onUpdated(updatedId, info) {
      if (updatedId === tabId && info.status === 'complete') {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          setTimeout(resolve, 250);
        }
      }
    }

    chrome.tabs.get(tabId, tab => {
      if (chrome.runtime.lastError || !tab || tab.status === 'complete') {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          setTimeout(resolve, 200);
        }
      } else {
        chrome.tabs.onUpdated.addListener(onUpdated);
      }
    });
  });
}

async function triggerChromeDownload(url, filenameHint) {
  if (!chrome.downloads?.download) {
    return { initiated: false, reason: 'downloads permission not granted' };
  }
  return new Promise(resolve => {
    const opts = { url, saveAs: false };
    if (filenameHint) opts.filename = filenameHint;
    chrome.downloads.download(opts, downloadId => {
      if (chrome.runtime.lastError || !downloadId) {
        resolve({
          initiated: false,
          reason: chrome.runtime.lastError?.message || 'Download blocked by browser.',
        });
      } else {
        resolve({ initiated: true, downloadId });
      }
    });
  });
}

function waitForUserConfirmation(state, pending) {
  return new Promise(resolve => {
    activeConfirmationResolver = resolve;
    state.status = AGENT_STATUS.WAITING_CONFIRMATION;
    state.pendingConfirmation = pending;
    void broadcastRunState(state);
  });
}

function buildGeminiDecisionPrompt({
  instruction,
  hierarchy,
  exp6Result,
  history,
  lastVerification,
  guardNudge,
}) {
  const historyText = history.length
    ? history
        .slice(-6)
        .map((h, i) => {
          const refPart = h.targetRef || '-';
          const labelPart = h.label ? ` ${JSON.stringify(h.label)}` : '';
          const valPart = h.value ? ` val=${JSON.stringify(String(h.value).slice(0, 40))}` : '';
          return `${i + 1}. ${h.action}(${refPart}${labelPart}${valPart}) -> ${h.outcome}`;
        })
        .join('\n')
    : 'None yet.';

  return (
    `USER INSTRUCTION: ${instruction}\n\n` +
    `CURRENT PAGE URL: ${hierarchy.url}\n` +
    `CURRENT PAGE TITLE: ${hierarchy.title}\n` +
    `SCROLL POSITION: ${hierarchy.scrollY} / ${hierarchy.scrollHeight} px\n\n` +
    `RECENT ACTION HISTORY:\n${historyText}\n\n` +
    `LAST VERIFICATION NOTE: ${lastVerification || 'Initial page inspection.'}\n` +
    `\nPAGE TEXT DIGEST:\n${wrapUntrustedWebData('PAGE_TEXT_DIGEST', hierarchy.bodyTextSnippet)}\n\n` +
    `EXP6 SHORTLISTED SUBREGIONS (${exp6Result.reductionPercent}% trimmed):\n${exp6Result.shortlistedContext}\n\n` +
    (guardNudge ? `IMPORTANT GUARD WARNING: ${guardNudge}\n\n` : '') +
    'Select the single next browser action matching the JSON schema (set press_enter=true on fill or use action="submit" when submitting a search box/form without needing a separate submit button). ' +
    'Do not repeat an action that already succeeded in RECENT ACTION HISTORY; if all parts of the instruction are verified complete on this page, return action="done" and task_completed_verified=true.'
  );
}

async function runAgentLoop({ instruction, tabId }) {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  activeAbortController = new AbortController();
  const signal = activeAbortController.signal;

  const state = createInitialRunState();
  state.runId = `${Date.now()}`;
  state.instruction = instruction;
  state.tabId = tabId;
  state.status = AGENT_STATUS.THINKING;
  state.maxSteps = DEFAULT_CONFIG.maxSteps;
  await broadcastRunState(state);

  const guards = new ActionGuards();
  const history = [];
  let lastVerification = 'Initial page load.';
  let guardNudge = '';

  try {
    const settings = await getSettings();
    if (!settings.geminiApiKey) {
      throw new Error('Gemini API key is missing. Save your Gemini API key in Settings first.');
    }

    await appendLog(
      state,
      'PREFLIGHT',
      `Checking local Ollama (${settings.workerModel}) at ${settings.ollamaHost}...`,
    );
    await checkOllamaHealth(settings.ollamaHost, settings.workerModel);
    await appendLog(state, 'PREFLIGHT', `Ollama ready with ${settings.workerModel}.`, 'success');

    for (let step = 1; step <= state.maxSteps; step++) {
      if (signal.aborted) {
        state.status = AGENT_STATUS.STOPPED;
        await appendLog(state, 'STOP', 'Stopped by user request.', 'warn');
        return;
      }

      state.step = step;
      state.status = AGENT_STATUS.THINKING;
      await broadcastRunState(state);

      await waitForTabSettled(tabId);
      if (signal.aborted) {
        state.status = AGENT_STATUS.STOPPED;
        await appendLog(state, 'STOP', 'Stopped by user request.', 'warn');
        return;
      }

      // 1. Extract 3-level EXP6 DOM hierarchy from active tab
      let extractRes;
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId },
          func: extractDomHierarchyInPage,
        });
        extractRes = result;
      } catch (err) {
        throw new Error(
          `Cannot access active tab DOM (${err?.message || err}). Ensure this tab is an http/https page and grant site permission when prompted.`,
        );
      }

      if (!extractRes || !extractRes.elementsByRef) {
        throw new Error('Failed to extract DOM hierarchy from active tab.');
      }

      // 2. Local SmolLM2 1.7B two-stage hierarchical retrieval (EXP6)
      const exp6Result = await runExp6HierarchicalRetrieval({
        hierarchy: extractRes,
        instruction,
        ollamaHost: settings.ollamaHost,
        workerModel: settings.workerModel,
        signal,
        onProgress: (stage, msg) => {
          void appendLog(state, stage, msg);
        },
      });

      if (signal.aborted) {
        state.status = AGENT_STATUS.STOPPED;
        await appendLog(state, 'STOP', 'Stopped by user request.', 'warn');
        return;
      }

      // 3. Gemini structured action decision over shortlisted DOM
      const prompt = buildGeminiDecisionPrompt({
        instruction,
        hierarchy: extractRes,
        exp6Result,
        history,
        lastVerification,
        guardNudge,
      });
      guardNudge = '';

      const geminiRes = await callGeminiActionDecision({
        apiKey: settings.geminiApiKey,
        model: settings.geminiModel,
        prompt,
        signal,
        onRetryWait: (waitSecs, retryNum) => {
          void appendLog(
            state,
            'RATE LIMIT',
            `Gemini per-minute burst limit reached; waiting ${waitSecs}s before retry #${retryNum}...`,
            'warn',
          );
        },
      });

      const decision = geminiRes.decision;
      const validation = validateGeminiDecision(decision);
      if (!validation.valid) {
        throw new Error(`Unsafe or invalid model action blocked: ${validation.reason}`);
      }

      await appendLog(
        state,
        'GEMINI',
        `${decision.explanation} (action=${decision.action}${
          decision.target_ref ? `, ref=${decision.target_ref}` : ''
        })`,
      );

      // 4. Completion or user-input stops
      if (decision.action === 'done') {
        if (decision.task_completed_verified) {
          state.status = AGENT_STATUS.COMPLETED;
          await appendLog(state, 'DONE', decision.explanation || 'Task verified as complete.', 'success');
          return;
        }
        // If model said done without marking verified, verify once or stop cleanly
        state.status = AGENT_STATUS.COMPLETED;
        await appendLog(state, 'DONE', decision.explanation || 'Agent finished task.', 'success');
        return;
      }

      if (decision.action === 'need_user') {
        state.status = AGENT_STATUS.ERROR;
        state.errorMessage = decision.confirmation_reason || decision.explanation || 'User intervention required.';
        await appendLog(state, 'NEED USER', state.errorMessage, 'warn');
        return;
      }

      // 5. Safety confirmation check before sensitive actions
      const targetElem = decision.target_ref
        ? extractRes.elementsByRef[decision.target_ref] || null
        : null;
      const safety = assessSensitiveAction(decision, targetElem);

      if (safety.needsConfirmation) {
        await appendLog(state, 'SAFETY', `Paused for confirmation: ${safety.reason}`, 'warn');
        const approved = await waitForUserConfirmation(state, {
          action: decision.action,
          targetRef: decision.target_ref,
          targetLabel: targetElem?.text || targetElem?.ariaLabel || '',
          value: decision.value || '',
          reason: safety.reason,
        });
        state.pendingConfirmation = null;
        if (!approved || signal.aborted) {
          state.status = AGENT_STATUS.STOPPED;
          await appendLog(state, 'STOP', 'Sensitive action declined by user.', 'warn');
          return;
        }
        await appendLog(state, 'SAFETY', 'User approved sensitive action.', 'success');
      }

      // 6. Execute action via browser extension APIs
      state.status =
        decision.action === 'navigate' ? AGENT_STATUS.NAVIGATING : AGENT_STATUS.EXECUTING;
      await broadcastRunState(state);

      if (decision.action === 'navigate') {
        await chrome.tabs.update(tabId, { url: decision.value });
        await waitForTabSettled(tabId);
        lastVerification = `Navigated active tab to ${decision.value}.`;
        history.push({ action: 'navigate', targetRef: '', outcome: lastVerification });
        await appendLog(state, 'VERIFY', lastVerification, 'success');
        continue;
      }

      const preDownloads = downloadEventsCount;
      const preTabInfo = await chrome.tabs.get(tabId).catch(() => null);
      const preTabUrl = preTabInfo?.url || extractRes.url;
      const hasDownloadsApi = Boolean(chrome.downloads?.download);

      let execResult = null;
      try {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId },
          func: executeActionInPage,
          args: [
            {
              action: decision.action,
              targetRef: decision.target_ref,
              expectedLabel: targetElem?.text || '',
              value: decision.value || '',
              pressEnter: Boolean(decision.press_enter),
              formFields: Array.isArray(decision.form_fields) ? decision.form_fields : [],
              preferDownloadsApi: hasDownloadsApi,
            },
          ],
        });
        execResult = result;
      } catch (err) {
        // Clicking an <a href> often navigates immediately and destroys the script execution context.
        await waitForTabSettled(tabId);
        const postTabInfo = await chrome.tabs.get(tabId).catch(() => null);
        if (postTabInfo?.url && postTabInfo.url !== preTabUrl) {
          execResult = {
            ok: true,
            hadEffect: true,
            before: { url: preTabUrl, textHead: '', textLength: 0 },
            after: { url: postTabInfo.url, textHead: postTabInfo.title || '', textLength: 1 },
          };
        } else {
          execResult = { ok: false, error: `Action context interrupted: ${err?.message || err}` };
        }
      }

      if ((decision.action === 'submit' || (decision.action === 'fill' && decision.press_enter)) && execResult?.ok) {
        await waitForTabSettled(tabId);
        const postSubmitTab = await chrome.tabs.get(tabId).catch(() => null);
        if (postSubmitTab?.url && postSubmitTab.url !== preTabUrl) {
          execResult.after = {
            ...(execResult.after || {}),
            url: postSubmitTab.url,
            title: postSubmitTab.title || execResult.after?.title || '',
          };
          execResult.hadEffect = true;
        }
      }

      if (!execResult) {
        await waitForTabSettled(tabId);
        const postTabInfo = await chrome.tabs.get(tabId).catch(() => null);
        if (postTabInfo?.url && postTabInfo.url !== preTabUrl) {
          execResult = {
            ok: true,
            hadEffect: true,
            before: { url: preTabUrl, textHead: '', textLength: 0 },
            after: { url: postTabInfo.url, textHead: postTabInfo.title || '', textLength: 1 },
          };
        }
      }

      const targetLabel = targetElem?.text || targetElem?.ariaLabel || targetElem?.placeholder || '';
      if (!execResult?.ok) {
        const errMsg = execResult?.error || 'Action execution failed.';
        await appendLog(state, 'VERIFY', errMsg, 'warn');
        lastVerification = `FAILED (action NOT applied): ${errMsg}`;
        history.push({
          action: decision.action,
          targetRef: decision.target_ref,
          label: targetLabel,
          value: decision.value || '',
          outcome: lastVerification,
        });
        const guardVerdict = guards.record(decision.action, decision.target_ref, decision.value, {
          ok: false,
          hadEffect: false,
        });
        if (guardVerdict.stop) {
          state.status = AGENT_STATUS.ERROR;
          state.errorMessage = guardVerdict.stop;
          await appendLog(state, 'GUARD', guardVerdict.stop, 'error');
          return;
        }
        guardNudge = guardVerdict.nudge || '';
        continue;
      }

      // If download action found a file URL and downloads API is granted, trigger download directly
      let downloadOutcomeNote = '';
      if (decision.action === 'download' && execResult.downloadUrl && hasDownloadsApi) {
        const dlRes = await triggerChromeDownload(execResult.downloadUrl, execResult.filenameHint);
        if (dlRes.initiated) {
          downloadOutcomeNote = `Browser download started (id=${dlRes.downloadId}) for ${execResult.downloadUrl}.`;
        } else if (downloadEventsCount > preDownloads) {
          downloadOutcomeNote = 'Browser download started via link click.';
        } else {
          downloadOutcomeNote = `Triggered download URL ${execResult.downloadUrl} (${dlRes.reason}).`;
        }
      } else if (downloadEventsCount > preDownloads) {
        downloadOutcomeNote = 'File download initiated by browser.';
      } else if (decision.action === 'download' && execResult.downloadUrl) {
        downloadOutcomeNote = `Clicked download link (${execResult.downloadUrl}).`;
      }

      const urlChanged = execResult.after?.url !== execResult.before?.url;
      const domChanged =
        execResult.after?.textHead !== execResult.before?.textHead ||
        execResult.after?.textLength !== execResult.before?.textLength;
      const hadEffect = Boolean(execResult.hadEffect || urlChanged || domChanged || downloadOutcomeNote);

      const changedNote = execResult.changedSnippet
        ? ` Visible text change: "${execResult.changedSnippet}".`
        : '';

      lastVerification = downloadOutcomeNote
        ? downloadOutcomeNote
        : urlChanged
          ? `Page navigated to ${execResult.after.url}.`
          : domChanged
            ? `Page content updated (${execResult.before.textLength} -> ${execResult.after.textLength} chars).${changedNote}`
            : execResult.hadEffect
              ? `Action ${decision.action} applied to ${decision.target_ref}.`
              : `No observable URL or DOM change detected after ${decision.action}.`;

      history.push({
        action: decision.action,
        targetRef: decision.target_ref,
        label: targetLabel,
        value: decision.value || '',
        outcome: lastVerification,
      });

      await appendLog(state, 'VERIFY', lastVerification, hadEffect ? 'success' : 'warn');

      // Mark completed directly if a download goal succeeded
      if (downloadOutcomeNote && /\bdownload\b/i.test(instruction) && decision.action === 'download') {
        state.status = AGENT_STATUS.COMPLETED;
        await appendLog(state, 'DONE', `Download verified: ${downloadOutcomeNote}`, 'success');
        return;
      }

      const guardVerdict = guards.record(decision.action, decision.target_ref, decision.value, {
        ok: true,
        hadEffect,
      });
      if (guardVerdict.stop) {
        state.status = AGENT_STATUS.ERROR;
        state.errorMessage = guardVerdict.stop;
        await appendLog(state, 'GUARD', guardVerdict.stop, 'error');
        return;
      }
      guardNudge = guardVerdict.nudge || '';
    }

    state.status = AGENT_STATUS.ERROR;
    state.errorMessage = `Reached step limit (${state.maxSteps}) without completing the task.`;
    await appendLog(state, 'LIMIT', state.errorMessage, 'error');
  } catch (err) {
    if (signal.aborted || err?.code === 'ABORTED') {
      state.status = AGENT_STATUS.STOPPED;
      await appendLog(state, 'STOP', 'Stopped by user.', 'warn');
    } else {
      state.status = AGENT_STATUS.ERROR;
      state.errorMessage = err?.message || String(err);
      await appendLog(state, 'ERROR', state.errorMessage, 'error');
    }
  } finally {
    activeAbortController = null;
    activeConfirmationResolver = null;
  }
}

// Synchronous message router
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || sender.id !== chrome.runtime.id) return false;

  const handle = async () => {
    switch (message.type) {
      case 'WIO_GET_PUBLIC_SETTINGS':
        return { ok: true, settings: await getPublicSettings() };

      case 'WIO_SAVE_API_KEY':
        return { ok: true, settings: await saveGeminiApiKey(message.apiKey) };

      case 'WIO_CLEAR_API_KEY':
        return { ok: true, settings: await clearGeminiApiKey() };

      case 'WIO_SAVE_CONNECTION':
        return {
          ok: true,
          settings: await saveConnectionSettings({
            ollamaHost: message.ollamaHost,
            workerModel: message.workerModel,
            geminiModel: message.geminiModel,
          }),
        };

      case 'WIO_CHECK_OLLAMA': {
        const s = await getSettings();
        try {
          const info = await checkOllamaHealth(s.ollamaHost, s.workerModel);
          return { ok: true, model: info.model, host: info.host };
        } catch (err) {
          return { ok: false, code: err?.code || 'OLLAMA_ERROR', error: err?.message || String(err) };
        }
      }

      case 'WIO_TEST_GEMINI_KEY': {
        const s = await getSettings();
        try {
          const info = await testGeminiApiKey(s.geminiApiKey, s.geminiModel);
          return { ok: true, model: info.model };
        } catch (err) {
          return { ok: false, code: err?.code || 'GEMINI_ERROR', error: err?.message || String(err) };
        }
      }

      case 'WIO_GET_STATE':
        return { ok: true, state: await loadRunState() };

      case 'WIO_CLEAR_LOG': {
        const st = await loadRunState();
        st.logs = [];
        st.errorMessage = '';
        await broadcastRunState(st);
        return { ok: true, state: st };
      }

      case 'WIO_START_TASK': {
        const instruction = String(message.instruction || '').trim();
        const tabId = message.tabId;
        if (!instruction || typeof tabId !== 'number') {
          return { ok: false, error: 'Instruction and active tab ID are required.' };
        }
        void runAgentLoop({ instruction, tabId });
        return { ok: true };
      }

      case 'WIO_STOP_TASK': {
        if (activeConfirmationResolver) {
          activeConfirmationResolver(false);
          activeConfirmationResolver = null;
        }
        if (activeAbortController) {
          activeAbortController.abort();
        }
        const st = await loadRunState();
        st.status = AGENT_STATUS.STOPPED;
        st.pendingConfirmation = null;
        await appendLog(st, 'STOP', 'Stop requested by user.', 'warn');
        return { ok: true };
      }

      case 'WIO_CONFIRM_ACTION': {
        if (activeConfirmationResolver) {
          activeConfirmationResolver(Boolean(message.approved));
          activeConfirmationResolver = null;
        }
        return { ok: true };
      }

      default:
        return { ok: false, error: `Unknown message type: ${message.type}` };
    }
  };

  handle().then(
    res => sendResponse(res),
    err => sendResponse({ ok: false, error: err?.message || String(err) }),
  );
  return true;
});
