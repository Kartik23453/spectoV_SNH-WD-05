# WebIntentOS — Intent-Based Web Navigation (SNH-WD-05)

**WebIntentOS** is a lightweight Chrome / Microsoft Edge Manifest V3 browser extension that lets you navigate any webpage using plain English instructions. Instead of sending an entire bloated webpage to a cloud LLM on every step, WebIntentOS runs a **two-stage local-to-cloud hierarchical DOM retrieval pipeline (EXP6)** directly inside your browser session.

> **Benchmark Context:** In our prior controlled research benchmark ([`spectoV`](https://github.com/Kartik23453/spectoV), branch `experiment/webintentos-benchmark`), the **EXP6 Hierarchical Retrieval** architecture achieved 91.7% task success across 36 controlled trials (12 deterministic tasks × 3 repetitions). That result reflects a small controlled test suite, not universal accuracy across every live website.

---

## 1. How EXP6 Hierarchical Retrieval Works (Simple Explanation)

Modern webpages contain thousands of HTML elements—navigation bars, sidebars, ads, wrappers, and boilerplate—that waste cloud API tokens and distract AI models. WebIntentOS solves this in **three stages** (implementing **EXP6**, distinct from the RAPTOR-style `exp6b` summarization variant):

1. **Build a 3-Level Page Map (`src/content/dom_hierarchy_extractor.js`):**
   - **Level 0 (Root):** The webpage URL, title, and scroll state.
   - **Level 1 (Top Regions):** Major sections like `<header>`, `<nav>`, `<aside>`, `<main>`, and `<footer>`.
   - **Level 2 (Subregions):** Cards, `<article>` blocks, `<form>` blocks, lists, and tables inside each region.
   - **Level 3 (Controls):** Visible interactive buttons, links, inputs, and dropdowns tagged with stable `data-wio-ref` IDs (`e1`, `e2`, ...). Hidden elements and `<script>`/`<style>` blocks are excluded.

2. **Two-Stage Local Filtering with SmolLM2 1.7B (`src/background/exp6_retriever.js`):**
   - **Stage 1:** Local `SmolLM2 1.7B` (via Ollama) reads only short summaries of the top-level regions and picks the 1–2 most relevant regions (e.g., `<main>` instead of distracting sidebars).
   - **Stage 2:** `SmolLM2 1.7B` inspects only the subregions inside those selected regions and narrows down the shortlist to the relevant controls.

3. **Cloud Action Decision with Gemini + Live Verification (`src/background/gemini_client.js`, `service_worker.js`):**
   - **Gemini** (`gemini-3.5-flash-lite` by default; configurable in Settings) receives **only the shortlisted DOM controls** and outputs one structured JSON action (`click`, `fill` with optional `press_enter`, `select`, `submit`, `scroll`, `download`, `navigate`, `done`, or `need_user`)—never arbitrary JavaScript or shell commands.
   - **Execution & Verification (`src/content/dom_action_executor.js`):** Before acting, the extension revalidates that the target element still exists, is visible, and has not changed underneath dynamically. After acting, it verifies URL changes, visible DOM text deltas, or initiated file downloads, and continues multi-step execution until the goal is verified complete.

---

## 2. Project Structure

```text
spectoV_SNH-WD-05/
├── manifest.json                         # Manifest V3 config (activeTab, tabs, scripting, storage, sidePanel + optional downloads/hosts)
├── LICENSE                               # Apache License 2.0
├── THIRD_PARTY_NOTICES.md                # Attribution for Nanobrowser patterns, EXP6 research, SmolLM2, Gemini
├── package.json                          # Zero-build ES module package (`npm test` -> node --test)
├── assets/                               # Original geometric WebIntentOS PNG icons (16, 32, 48, 128 px)
├── scripts/
│   ├── generate_icons.py                 # Generates extension icons using Pillow
│   └── start_ollama_cors.ps1             # Starts Ollama with OLLAMA_ORIGINS="chrome-extension://*"
├── src/
│   ├── shared/
│   │   ├── constants.js                  # Status enums, default models, sensitive-action patterns
│   │   └── schema.js                     # Gemini responseSchema, JSON parser, untrusted-data fencing
│   ├── background/
│   │   ├── service_worker.js             # MV3 worker, side panel binding, agent execution & verification loop
│   │   ├── exp6_retriever.js             # EXP6 Stage 1 + Stage 2 local retrieval via SmolLM2 1.7B
│   │   ├── ollama_client.js              # Local Ollama client + HTTP 403 CORS / missing-model diagnostics
│   │   ├── gemini_client.js              # Direct Gemini REST v1beta client (x-goog-api-key, structured JSON)
│   │   ├── action_guards.js              # Loop/no-effect guards + sensitive-action confirmation classifier
│   │   └── storage.js                    # chrome.storage.local settings & run-state persistence
│   ├── content/
│   │   ├── dom_hierarchy_extractor.js    # Active-tab 3-level EXP6 DOM hierarchy extractor
│   │   └── dom_action_executor.js        # Reference revalidation, click/fill/select/scroll/download + delta check
│   └── sidepanel/
│       ├── sidepanel.html                # Extension sidebar interface
│       ├── sidepanel.css                 # Dark neo-brutalist developer UI
│       └── sidepanel.js                  # Controls: instruction, Start/Stop, confirmation modal, logs, settings
└── tests/
    ├── unit_exp6_and_guards.test.js      # Fast Node unit tests (`npm test`)
    ├── e2e_extension_test.py             # Live Playwright Edge MV3 extension E2E suite (7 scenarios)
    └── fixtures/
        └── exam_portal_server.py         # Local deterministic test portal (papers, PDF download, forms, prompt injection)
```

---

## 3. Prerequisites & Setup

### Step 1 — Install and Start Ollama with `smollm2:1.7b`

WebIntentOS runs **SmolLM2 1.7B** locally via Ollama. No NVIDIA GPU is required—it works on CPU-only machines (though CPU inference takes a few seconds longer per step).

1. Install Ollama from [ollama.com/download](https://ollama.com/download).
2. Download the local worker model:
   ```bash
   ollama pull smollm2:1.7b
   ```
3. **Important — Enable Browser Extension CORS (`OLLAMA_ORIGINS`):**
   Browser extensions send an `Origin: chrome-extension://<extension-id>` header, which Ollama rejects with `HTTP 403 Forbidden` unless permitted. Start Ollama with `OLLAMA_ORIGINS` set:

   - **Windows PowerShell** (close the Ollama tray app first if running):
     ```powershell
     .\scripts\start_ollama_cors.ps1
     # Or manually:
     $env:OLLAMA_ORIGINS = "chrome-extension://*"
     ollama serve
     ```
   - **macOS / Linux:**
     ```bash
     OLLAMA_ORIGINS="chrome-extension://*" ollama serve
     ```

### Step 2 — Obtain a Gemini API Key

1. Create an API key in [Google AI Studio](https://aistudio.google.com/).
2. Open the WebIntentOS Side Panel in your browser, expand **Settings**, paste your key, and click **Save** (then **Test Gemini Key** to verify).
3. **Security note:** Your key is stored locally in `chrome.storage.local` on your browser profile and sent directly from the extension service worker to Google's `generativelanguage.googleapis.com` API using the `x-goog-api-key` header. It is never logged or sent to any third-party backend. However, local extension storage does not protect against a compromised host machine or malicious local software with profile access; use **Clear** whenever you want to remove the key.

### Step 3 — Load the Extension in Chrome or Microsoft Edge

Because WebIntentOS uses pure ES modules with zero build tooling required, you can load the project folder directly:

1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Microsoft Edge).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this `spectoV_SNH-WD-05` folder.
4. Click the **WebIntentOS** toolbar icon to open the Side Panel alongside any webpage.

---

## 4. Safety & Security Controls

- **Confirmation before sensitive actions:** Both the Gemini decision policy and a deterministic client-side classifier pause in `WAITING FOR CONFIRMATION` before purchases/payments, sending emails/messages, deleting data, or uploading files (`<input type="file">`).
- **Immediate Stop control:** Clicking **Stop** triggers an `AbortController` that cancels in-flight Ollama/Gemini network requests and halts subsequent steps.
- **Prompt injection boundary:** Webpage text is sanitized and wrapped in `<UNTRUSTED_WEBPAGE_DATA>` tags; system instructions forbid following commands embedded inside webpage text.
- **No arbitrary code execution:** Gemini cannot output or evaluate arbitrary JavaScript or shell commands—only schema-validated actions over `[data-wio-ref]` controls.
- **Least-privilege Manifest V3:** Required permissions are limited to `activeTab`, `tabs`, `scripting`, `storage`, `sidePanel`, and hosts for Gemini + localhost Ollama. File downloads (`downloads`) and per-origin multi-step persistence are requested optionally when needed.

---

## 5. Testing

### Unit Tests (No Browser or API Keys Required)
```bash
npm test
# or directly:
node --test tests/unit_exp6_and_guards.test.js
```
Tests the 3-level DOM hierarchy builder, hidden-element filtering, EXP6 two-stage retrieval, loop/no-effect guards, sensitive-action gating, prompt-injection fencing, and Ollama CORS/Gemini key error paths.

### Live End-to-End Extension Test (Playwright + Edge + Local Portal + Ollama + Gemini)
Requires Python + Playwright (`chromium`/`msedge`), `smollm2:1.7b` pulled in Ollama, and `GEMINI_API_KEY` set in the environment:
```powershell
$env:GEMINI_API_KEY = "your_key_here"
$env:PYTHONPATH = (Get-Location).Path
python -u tests\e2e_extension_test.py
```
Verifies real unpacked MV3 loading in Edge, active tab detection, live Ollama CORS communication, invalid vs. valid Gemini key handling, multi-step navigation + PDF download (`cs301-spring-2026.pdf`), prompt-injection immunity, form input + `<select>` filling, sensitive-action confirmation cancellation, Stop interruption, delayed dynamic DOM interaction, Enter-only search submission + styled hidden-checkbox product Compare flow, and Ollama-offline error handling.

---

## 6. Known Limitations

1. **Cross-origin / Shadow DOM boundaries:** `document.querySelectorAll` inspects the main document frame; closed Shadow DOM roots and cross-origin `<iframe>` internals are not pierced.
2. **Optional host permission prompt:** Because `activeTab` is revoked on cross-origin navigation, multi-step journeys starting on a page may prompt once to allow access to that tab's origin.
3. **Small local model tradeoffs:** On pages with many unfamiliar regions, `SmolLM2 1.7B` occasionally selects noisy regions or returns empty JSON; deterministic fallback recovery keeps the workflow moving when that happens, at slightly larger context size.
4. **CPU speed:** CPU-only execution of `smollm2:1.7b` is noticeably slower than GPU inference (several seconds per step).

---

## 7. License & Attribution

Licensed under the **Apache License, Version 2.0** (`LICENSE`). See `THIRD_PARTY_NOTICES.md` for attribution of architectural patterns inspired by [Nanobrowser](https://github.com/nanobrowser/nanobrowser) (Apache-2.0), the EXP6 research benchmark, and visual inspiration from `https://snh.hiringspectov.com/` (no SpectoV logos or assets included).
