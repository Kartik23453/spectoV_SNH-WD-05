/**
 * Self-contained DOM action executor injected into the active browser tab.
 * Revalidates element references, visibility, and label stability immediately before acting.
 */

export async function executeActionInPage(payload) {
  try {
  function cleanText(raw, maxLen = 140) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
  }

  function snapshotSummary() {
    const raw = String(document.body ? document.body.innerText : '');
    const text = cleanText(raw, 600);
    return {
      url: window.location ? window.location.href : '',
      title: document.title || '',
      scrollY: typeof window.scrollY === 'number' ? Math.round(window.scrollY) : 0,
      textLength: raw.length,
      textHead: text,
    };
  }

  function computeChangedSnippet(beforeSnap, afterSnap) {
    if (beforeSnap.textHead === afterSnap.textHead) return '';
    const beforeLines = new Set(beforeSnap.textHead.split(/\s+/).filter(Boolean));
    const addedWords = afterSnap.textHead.split(/\s+/).filter(w => w && !beforeLines.has(w));
    if (addedWords.length > 0) {
      return cleanText(addedWords.join(' '), 160);
    }
    return cleanText(afterSnap.textHead, 160);
  }

  function isStillVisible(el) {
    if (!el || !el.isConnected) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (typeof window !== 'undefined' && window.getComputedStyle) {
        const cs = window.getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) {
          return false;
        }
      }
      cur = cur.parentElement;
    }
    if (el.getBoundingClientRect) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
    }
    return true;
  }

  function setNativeValue(el, val) {
    const strVal = String(val ?? '');
    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (tag === 'SELECT') {
      const desired = strVal.trim().toLowerCase();
      for (const opt of Array.from(el.options || [])) {
        if (
          String(opt.value).toLowerCase() === desired ||
          cleanText(opt.textContent, 80).toLowerCase() === desired ||
          cleanText(opt.textContent, 80).toLowerCase().includes(desired)
        ) {
          el.value = opt.value;
          break;
        }
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const proto =
      tag === 'TEXTAREA'
        ? window.HTMLTextAreaElement?.prototype
        : window.HTMLInputElement?.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, strVal);
    } else {
      el.value = strVal;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function getElementCurrentLabel(el) {
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const id = el.getAttribute?.('id');
      let assocLabel = '';
      if (id && typeof document.querySelector === 'function') {
        try {
          const esc = typeof CSS !== 'undefined' && CSS?.escape ? CSS.escape(id) : id;
          const lbl = document.querySelector(`label[for="${esc}"]`);
          if (lbl) assocLabel = cleanText(lbl.innerText || lbl.textContent, 120);
        } catch {
          assocLabel = '';
        }
      }
      if (!assocLabel && el.closest) {
        const parentLbl = el.closest('label');
        if (parentLbl) assocLabel = cleanText(parentLbl.innerText || parentLbl.textContent, 120);
      }
      return cleanText(
        assocLabel ||
          el.getAttribute?.('aria-label') ||
          el.getAttribute?.('placeholder') ||
          el.getAttribute?.('name') ||
          el.value ||
          '',
        120,
      );
    }
    return cleanText(
      el.innerText ||
        el.textContent ||
        el.getAttribute?.('aria-label') ||
        el.getAttribute?.('title') ||
        el.value ||
        el.querySelector?.('[aria-label]')?.getAttribute?.('aria-label') ||
        el.querySelector?.('img[alt]')?.getAttribute?.('alt') ||
        el.querySelector?.('svg title')?.textContent ||
        '',
      120,
    );
  }

  function revalidateRef(ref, expectedLabel) {
    const el = document.querySelector(`[data-wio-ref="${ref}"]`);
    if (!el) {
      return { ok: false, staleRef: true, error: `Element [${ref}] no longer exists on the page.` };
    }
    if (!isStillVisible(el)) {
      return { ok: false, staleRef: true, error: `Element [${ref}] became hidden or detached.` };
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') {
      return { ok: false, staleRef: false, error: `Element [${ref}] is disabled.` };
    }
    if (expectedLabel) {
      const curLabel = getElementCurrentLabel(el).toLowerCase();
      const exp = String(expectedLabel).toLowerCase();
      if (curLabel && exp && !curLabel.includes(exp.slice(0, 12)) && !exp.includes(curLabel.slice(0, 12))) {
        return {
          ok: false,
          staleRef: true,
          error: `Element [${ref}] label changed dynamically ("${curLabel}" != "${exp}"). Re-extracting.`,
        };
      }
    }
    return { ok: true, el };
  }

  const before = snapshotSummary();
  const { action, targetRef, expectedLabel, value, formFields } = payload || {};

  // Fill any multi-field form items first if supplied
  if (Array.isArray(formFields) && formFields.length > 0) {
    for (const field of formFields) {
      const check = revalidateRef(field.ref, '');
      if (!check.ok) return { ...check, before, after: snapshotSummary() };
      if (check.el.scrollIntoView) {
        check.el.scrollIntoView({ behavior: 'instant', block: 'center' });
      }
      check.el.focus?.();
      setNativeValue(check.el, field.value);
    }
  }

  if (action === 'scroll') {
    const dir = String(value || 'down').toLowerCase() === 'up' ? -1 : 1;
    const stepPx = Math.max(300, Math.round((window.innerHeight || 720) * 0.75));
    window.scrollBy({ top: dir * stepPx, behavior: 'instant' });
    await new Promise(r => setTimeout(r, 150));
    const after = snapshotSummary();
    return {
      ok: true,
      hadEffect: after.scrollY !== before.scrollY,
      before,
      after,
    };
  }

  const targetCheck = revalidateRef(targetRef, expectedLabel);
  if (!targetCheck.ok) {
    return { ...targetCheck, before, after: snapshotSummary() };
  }
  const el = targetCheck.el;
  if (el.scrollIntoView) {
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
  }

  function isSubmitTriggerMatch(candidate, selfEl) {
    if (!candidate || candidate === selfEl || !isStillVisible(candidate)) return false;
    const hint = [
      candidate.getAttribute?.('type'),
      candidate.getAttribute?.('aria-label'),
      candidate.getAttribute?.('title'),
      candidate.getAttribute?.('data-testid'),
      candidate.getAttribute?.('id'),
      typeof candidate.className === 'string' ? candidate.className : '',
      candidate.innerText || candidate.textContent,
    ]
      .filter(Boolean)
      .join(' ');
    if (/\b(clear|close|reset|cancel|voice|mic|remove)\b/i.test(hint)) return false;
    return (
      String(candidate.getAttribute?.('type') || '').toLowerCase() === 'submit' ||
      /\b(search|submit|find|go)\b/i.test(hint)
    );
  }

  async function submitOrPressEnter(targetEl, baseline) {
    targetEl.focus?.();
    let notCanceled = true;
    if (typeof KeyboardEvent === 'function') {
      const keyOpts = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      notCanceled = targetEl.dispatchEvent(new KeyboardEvent('keydown', keyOpts));
      targetEl.dispatchEvent(new KeyboardEvent('keypress', keyOpts));
      targetEl.dispatchEvent(new KeyboardEvent('keyup', keyOpts));
    }
    await new Promise(r => setTimeout(r, 180));

    let mid = snapshotSummary();
    if (mid.url !== baseline.url || mid.textHead !== baseline.textHead || mid.textLength !== baseline.textLength) {
      return;
    }

    const form = targetEl.form || targetEl.closest?.('form') || null;
    if (form && notCanceled) {
      try {
        if (typeof form.requestSubmit === 'function') {
          form.requestSubmit();
        } else {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
      } catch {
        form.dispatchEvent?.(new Event('submit', { bubbles: true, cancelable: true }));
      }
      await new Promise(r => setTimeout(r, 260));
    }

    mid = snapshotSummary();
    if (mid.url !== baseline.url || mid.textHead !== baseline.textHead || mid.textLength !== baseline.textLength) {
      return;
    }

    const searchBox = form || targetEl.closest?.('[role="search"], [class*="search" i]');
    if (searchBox?.querySelectorAll) {
      const triggers = Array.from(
        searchBox.querySelectorAll(
          'button, [role="button"], input[type="submit"], [class*="search-icon" i], [class*="searchIcon" i], [data-testid*="search" i]',
        ),
      );
      const match = triggers.find(c => isSubmitTriggerMatch(c, targetEl));
      if (match) {
        match.click?.();
        await new Promise(r => setTimeout(r, 260));
      }
    }
  }

  if (action === 'fill') {
    el.click?.();
    el.focus?.();
    setNativeValue(el, value);
    if (payload?.pressEnter) {
      await submitOrPressEnter(el, before);
    } else {
      await new Promise(r => setTimeout(r, 180));
    }
    const after = snapshotSummary();
    const domUpdated =
      after.url !== before.url ||
      after.textHead !== before.textHead ||
      after.textLength !== before.textLength;
    return {
      ok: true,
      hadEffect: domUpdated || String(el.value || '') === String(value ?? ''),
      changedSnippet: computeChangedSnippet(before, after),
      before,
      after,
    };
  }

  if (action === 'submit') {
    await submitOrPressEnter(el, before);
    const after = snapshotSummary();
    const domUpdated =
      after.url !== before.url ||
      after.textHead !== before.textHead ||
      after.textLength !== before.textLength;
    return {
      ok: true,
      hadEffect: domUpdated,
      changedSnippet: computeChangedSnippet(before, after),
      before,
      after,
    };
  }

  if (action === 'select') {
    if (el.tagName.toLowerCase() !== 'select') {
      return {
        ok: false,
        staleRef: false,
        error: `Target [${targetRef}] is <${el.tagName.toLowerCase()}>, not a <select>.`,
        before,
        after: snapshotSummary(),
      };
    }
    const desired = String(value || '').trim().toLowerCase();
    let matched = false;
    for (const opt of Array.from(el.options || [])) {
      if (
        String(opt.value).toLowerCase() === desired ||
        cleanText(opt.textContent, 80).toLowerCase() === desired ||
        cleanText(opt.textContent, 80).toLowerCase().includes(desired)
      ) {
        el.value = opt.value;
        matched = true;
        break;
      }
    }
    if (!matched) {
      return {
        ok: false,
        staleRef: false,
        error: `Option "${value}" not found in <select> [${targetRef}].`,
        before,
        after: snapshotSummary(),
      };
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 120));
    const after = snapshotSummary();
    return { ok: true, hadEffect: true, before, after };
  }

  if (action === 'download') {
    const rawHref = el.getAttribute('href');
    let resolvedUrl = '';
    if (rawHref) {
      try {
        resolvedUrl = new URL(rawHref, window.location.href).href;
      } catch {
        resolvedUrl = '';
      }
    }
    const isDirectFile =
      el.hasAttribute('download') ||
      /\.(pdf|docx?|xlsx?|csv|zip|txt|json|pptx?)($|\?)/i.test(resolvedUrl);

    if (resolvedUrl && isDirectFile && payload?.preferDownloadsApi) {
      return {
        ok: true,
        hadEffect: true,
        downloadUrl: resolvedUrl,
        filenameHint: el.getAttribute('download') || '',
        before,
        after: snapshotSummary(),
      };
    }
    // Native DOM click fallback (or JS download trigger button)
    el.click();
    await new Promise(r => setTimeout(r, 250));
    const after = snapshotSummary();
    const domChanged = after.url !== before.url || after.textHead !== before.textHead;
    return {
      ok: true,
      hadEffect: domChanged || Boolean(resolvedUrl) || isDirectFile,
      downloadUrl: resolvedUrl,
      before,
      after,
    };
  }

  if (action === 'click') {
    el.click();
    await new Promise(r => setTimeout(r, 150));
    const after = snapshotSummary();
    const hadEffect =
      after.url !== before.url ||
      after.textHead !== before.textHead ||
      after.textLength !== before.textLength;
    return {
      ok: true,
      hadEffect,
      changedSnippet: computeChangedSnippet(before, after),
      before,
      after,
    };
  }

  return {
    ok: false,
    staleRef: false,
    error: `Unhandled injected action "${action}".`,
    before,
    after: snapshotSummary(),
  };
  } catch (err) {
    return {
      ok: false,
      staleRef: false,
      error: `Page executor error: ${err?.message || String(err)}`,
    };
  }
}
