/**
 * Self-contained DOM hierarchy extractor injected into the active tab via chrome.scripting.executeScript.
 * Constructs the 3-level EXP6 hierarchy: Root -> Top Regions -> Semantic Subregions -> Interactive Refs.
 * Also exported as a pure function for Node unit testing without browser dependencies.
 */

export function extractDomHierarchyInPage() {
  const INTERACTIVE_SELECTOR =
    'a[href], button, input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [contenteditable="true"]';

  function cleanText(raw, maxLen = 320) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim();
    return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
  }

  function isAriaHidden(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isElementVisible(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (typeof window !== 'undefined' && window.getComputedStyle) {
        const cs = window.getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) {
          return false;
        }
      } else if (cur.hasAttribute && cur.hasAttribute('hidden')) {
        return false;
      }
      cur = cur.parentElement;
    }
    if (el.getBoundingClientRect) {
      const r = el.getBoundingClientRect();
      // Allow elements below viewport fold (scroll reachable) as long as they have non-zero layout box
      if (r.width <= 0 || r.height <= 0) return false;
      if (r.right < -200) return false;
    }
    return true;
  }

  function isObscuredInViewport(el) {
    if (!el.getBoundingClientRect || typeof document.elementFromPoint !== 'function') return false;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    if (r.top < 0 || r.left < 0 || r.top >= vh || r.left >= vw) return false;
    const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
    const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
    const topEl = document.elementFromPoint(cx, cy);
    return Boolean(topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el));
  }

  function findHeadingTexts(container, limit = 3) {
    const out = [];
    const hs = container.querySelectorAll('h1, h2, h3, h4');
    for (const h of hs) {
      const txt = cleanText(h.innerText || h.textContent, 120);
      if (txt && !out.includes(txt)) out.push(txt);
      if (out.length >= limit) break;
    }
    return out;
  }

  // 1. Discover visible interactive elements and assign stable wio-ref IDs
  const rawInteractive = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR));
  const elementsByRef = {};
  const orderedRefs = [];
  let seq = 0;

  for (const el of rawInteractive) {
    if (isAriaHidden(el) || !isElementVisible(el)) continue;
    seq += 1;
    const ref = `e${seq}`;
    el.setAttribute('data-wio-ref', ref);

    const tag = el.tagName.toLowerCase();
    const role =
      el.getAttribute('role') ||
      (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag);
    const inputType = (el.getAttribute('type') || '').toLowerCase();

    let labelText = '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const id = el.getAttribute('id');
      let assocLabel = '';
      if (id) {
        const lbl = document.querySelector(`label[for="${CSS?.escape ? CSS.escape(id) : id}"]`);
        if (lbl) assocLabel = cleanText(lbl.innerText || lbl.textContent, 120);
      }
      if (!assocLabel && el.closest) {
        const parentLbl = el.closest('label');
        if (parentLbl) assocLabel = cleanText(parentLbl.innerText || parentLbl.textContent, 120);
      }
      labelText =
        assocLabel ||
        cleanText(el.getAttribute('aria-label'), 120) ||
        cleanText(el.getAttribute('placeholder'), 120) ||
        cleanText(el.getAttribute('name'), 80) ||
        cleanText(el.value, 80);
    } else {
      labelText =
        cleanText(el.innerText || el.textContent, 140) ||
        cleanText(el.getAttribute('aria-label'), 120) ||
        cleanText(el.getAttribute('title'), 120) ||
        cleanText(el.value, 100);
    }

    const container = el.closest ? el.closest('article, section, .card, form, nav, aside, tr, li') : null;
    const cardContext = container
      ? cleanText(container.innerText || container.textContent, 240)
      : '';

    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    const options =
      tag === 'select'
        ? Array.from(el.options || [])
            .slice(0, 15)
            .map(o => cleanText(o.textContent, 60))
        : [];

    elementsByRef[ref] = {
      ref,
      tag,
      role,
      text: labelText,
      ariaLabel: cleanText(el.getAttribute('aria-label'), 120),
      title: cleanText(el.getAttribute('title'), 120),
      name: cleanText(el.getAttribute('name'), 80),
      placeholder: cleanText(el.getAttribute('placeholder'), 120),
      inputType,
      href: el.getAttribute('href') || '',
      hasDownloadAttr: el.hasAttribute('download'),
      currentValue: tag === 'input' || tag === 'textarea' || tag === 'select' ? String(el.value || '').slice(0, 80) : '',
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      obscured: isObscuredInViewport(el),
      inViewport:
        rect.top >= 0 &&
        rect.left >= 0 &&
        rect.top <= (window.innerHeight || 900),
      options,
      cardContext,
    };
    orderedRefs.push(ref);
  }

  // Helper to collect assigned visible refs inside a subtree
  function collectRefsInNode(node, allowedSet = null, excludeSet = null) {
    const found = [];
    const tagged = node.querySelectorAll('[data-wio-ref]');
    for (const child of tagged) {
      const ref = child.getAttribute('data-wio-ref');
      if (!ref || !elementsByRef[ref]) continue;
      if (allowedSet && !allowedSet.has(ref)) continue;
      if (excludeSet && excludeSet.has(ref)) continue;
      found.push(ref);
    }
    return found;
  }

  // 2. Level 1: Top-level semantic landmark regions (EXP6 pattern)
  const LANDMARK_SELECTOR = 'header, nav, aside, main, footer, [role="banner"], [role="navigation"], [role="main"], [role="complementary"], [role="contentinfo"]';
  const allLandmarks = Array.from(document.querySelectorAll(LANDMARK_SELECTOR));
  let regionNodes = allLandmarks.filter(node => {
    let p = node.parentElement;
    while (p) {
      if (p.matches && p.matches(LANDMARK_SELECTOR)) return false;
      p = p.parentElement;
    }
    return true;
  });

  if (regionNodes.length === 0) {
    regionNodes = Array.from(document.querySelectorAll('section, article, form'));
  }

  const regions = [];
  const coveredRefs = new Set();

  regionNodes.forEach((rNode, idx) => {
    const rRefs = collectRefsInNode(rNode, null, coveredRefs);
    if (rRefs.length === 0) return;

    const rId = `region_${regions.length}`;
    const headings = findHeadingTexts(rNode, 3);
    const tagName = rNode.tagName.toLowerCase();
    const ariaLbl = cleanText(rNode.getAttribute('aria-label'), 80);
    const rLabel = `<${tagName}> ${headings.join(' | ') || ariaLbl}`.trim();
    const rText = cleanText(rNode.innerText || rNode.textContent, 300);

    // 3. Level 2: Semantic subregions inside each region
    const subCandidateNodes = Array.from(
      rNode.querySelectorAll('article, form, section, table, ul, ol, [role="region"], [role="listitem"], .card, [class*="card"]'),
    );
    const subregions = [];
    const subCovered = new Set();
    const allowedInRegion = new Set(rRefs);

    subCandidateNodes.forEach(sNode => {
      const sRefs = collectRefsInNode(sNode, allowedInRegion, subCovered);
      if (sRefs.length === 0) return;
      const sId = `${rId}_sub_${subregions.length}`;
      const sHead = findHeadingTexts(sNode, 2);
      const sText = cleanText(sNode.innerText || sNode.textContent, 280);
      subregions.push({
        id: sId,
        label: `${sNode.tagName.toLowerCase()}: ${sHead.join(' | ') || 'block'}`,
        text: sText,
        refs: sRefs,
      });
      for (const r of sRefs) subCovered.add(r);
    });

    const leftoverRefs = rRefs.filter(r => !subCovered.has(r));
    if (leftoverRefs.length > 0) {
      subregions.push({
        id: `${rId}_sub_direct`,
        label: `${tagName}: direct controls`,
        text: cleanText(rText, 220),
        refs: leftoverRefs,
      });
    }

    regions.push({
      id: rId,
      tag: tagName,
      label: rLabel,
      text: rText,
      refs: rRefs,
      subregions,
    });
    for (const r of rRefs) coveredRefs.add(r);
  });

  // Catch any interactive controls outside landmark/semantic blocks
  const orphanRefs = orderedRefs.filter(r => !coveredRefs.has(r));
  if (orphanRefs.length > 0) {
    const rId = `region_${regions.length}`;
    regions.push({
      id: rId,
      tag: 'body',
      label: '<body> ungrouped page controls',
      text: cleanText(document.body ? document.body.innerText : '', 280),
      refs: orphanRefs,
      subregions: [
        {
          id: `${rId}_sub_0`,
          label: 'body: controls',
          text: cleanText(document.body ? document.body.innerText : '', 240),
          refs: orphanRefs,
        },
      ],
    });
  }

  const bodyText = cleanText(document.body ? document.body.innerText : '', 1200);
  const rawHtml = document.body && typeof document.body.innerHTML === 'string'
    ? document.body.innerHTML.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '')
    : '';
  const rawBodyLength = rawHtml.length || ((document.body ? (document.body.innerText || '').length : 0) + rawInteractive.length * 60);

  return {
    url: window.location ? window.location.href : '',
    title: document.title || '',
    scrollY: typeof window.scrollY === 'number' ? Math.round(window.scrollY) : 0,
    scrollHeight: document.documentElement ? document.documentElement.scrollHeight : 0,
    viewportHeight: typeof window.innerHeight === 'number' ? window.innerHeight : 720,
    bodyTextSnippet: bodyText,
    rawEstimatedChars: rawBodyLength,
    totalInteractiveCount: orderedRefs.length,
    regions,
    elementsByRef,
  };
}
