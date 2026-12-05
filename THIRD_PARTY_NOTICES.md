# Third-Party Notices and Attribution

WebIntentOS (SNH-WD-05) is licensed under the Apache License, Version 2.0 (see `LICENSE`).

## Architectural References & Adapted Patterns

1. **Nanobrowser** (`https://github.com/nanobrowser/nanobrowser`)
   - License: Apache License, Version 2.0
   - Reference usage: Inspires the Manifest V3 side-panel UX, synchronous service-worker event registration, minimal required/optional Chrome permissions separation, and loop/no-effect safety guard concepts (`src/background/action_guards.js` adapts the repeat-action / consecutive-error / no-effect stopping guard concepts originally explored in Nanobrowser's `src/agent/guards.ts`). No proprietary assets or full codebase copies were imported.

2. **WebIntentOS EXP6 Research Benchmark** (`https://github.com/Kartik23453/spectoV`, branch `experiment/webintentos-benchmark`)
   - Author: Kartik Goel
   - Reference usage: Implements the selected EXP6 3-level Hierarchical DOM Region Retrieval pipeline (`root -> top landmarks -> semantic subregions -> interactive elements`) using local `smollm2:1.7b` (Ollama) for coarse-to-fine pruning and Gemini for final structured action selection.

3. **Local & Cloud Models**
   - **SmolLM2 1.7B** (HuggingFaceTB / Ollama `smollm2:1.7b`, Apache-2.0): Runs locally via Ollama (`http://127.0.0.1:11434` / `http://localhost:11434`) for two-stage DOM region filtering.
   - **Google Gemini REST API (`generateContent`)**: Called directly from the extension service worker using the user's own API key (`x-goog-api-key`) and structured JSON schema outputs.

4. **Visual Inspiration**
   - Layout and color system inspired by the dark neo-brutalist technical aesthetic of `https://snh.hiringspectov.com/`. All logos, icons, typography setup, and extension stylesheets are original WebIntentOS work and do not include any SpectoV logos or proprietary assets, nor imply official affiliation.
