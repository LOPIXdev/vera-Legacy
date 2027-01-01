<p align="center">
  <img src="https://github.com/user-attachments/assets/512809f9-0bb5-4cd3-9420-8fbcd201f9fe" width="125" alt="VERA logo" />
</p>

# VERA — The Cost of Learning to Build Software

> **Not every valuable engineering project ends in a successful product.**

VERA was my first serious attempt to turn an ambitious AI assistant into a real, multi-user product—a **WhatsApp-based nutrition, weight, activity, and habit-tracking assistant** built so users could log everyday life through natural text, voice notes, and food photos instead of filling out forms.

What began with sound engineering principles grew from **1,274 to 9,615 lines** inside its central message processor, accumulated **21 backup folders** and **~29.9 MB of reports** (roughly **10× the size of `src/`**), and reached a point where **912/912 passing tests still broke on a live WhatsApp message** and **3/3 final provider responses failed schema validation**. This repository is not a commercial launch; it is a transparent engineering retrospective and a clean, offline recovery (`L1–L4`) of the core meal-confirmation workflow.

<p align="center">
  <img src="https://github.com/user-attachments/assets/2de9f9fc-86e9-4402-a9f0-5a86fb381c93" width="230" alt="Historical VERA WhatsApp Business invite-code access gate" />
  <img src="https://github.com/user-attachments/assets/e7ea16a5-cc05-403b-b282-027ef4cdac01" width="230" alt="Historical VERA food photo analysis with calorie range and explicit confirmation prompt" />
  <img src="https://github.com/user-attachments/assets/f5a9abd9-6f59-49f9-87fe-d11f0eb1ed60" width="230" alt="Historical VERA multi-turn meal clarification alongside simpler conversational replies" />
</p>
<p align="center">
  <sub><em>Historical WhatsApp Business tests (May 2026): invite-code access gate (left), food photo estimation with explicit confirmation (center), and multi-turn portion clarification next to simpler conversational replies (right).</em></sub>
</p>

---

## 1. The Ambition: What VERA Set Out to Be

Instead of asking users to open a dedicated diet app, pick a meal category, search for a dish, and enter grams, VERA aimed to live inside **WhatsApp** using a two-layer product model:

* **Shared Core Layer:** Invite-code onboarding (`30-day` trial access on a single WhatsApp Business number), meal logging via text/voice/photo, weight/activity/sleep tracking, daily/weekly reports, corrections, and explicit confirmation gates.
* **Personal Layer:** Individual goals, dietary preferences, allergies, dislikes, tone, reminders, and behavioral context—intended to evolve over time behind a conversational intelligence layer named **CORTEX** and seven conceptual specialist roles (*Nutrition, Memory, Report, Reminder, Media, Safety, Motivation*).

### Vision vs. Live Reality

| Product Area | Intended Vision | What Actually Reached Live Testing |
|---|---|---|
| **Onboarding** | Conversational setup & 30-day trial | Working invite-code access gate (`VERA-XXXX-XXXX`) on WhatsApp Business |
| **Food Photos** | Accurate meal & packaged-label parsing | Working calorie/protein range estimates with uncertainty notes & explicit confirmation |
| **Voice Notes** | Seamless voice-to-intent routing | Partial: short clips could hit fallback or formatting quirks (e.g., `1 100 g`) |
| **Multi-turn Logging** | Natural follow-ups without losing context | Required deep debugging (`S4G.1I`) to align async repair paths |
| **Life Coaching (`CORTEX`)** | Pattern-aware recovery & daily focus | Often fell back to generic chat replies (e.g., *"Canım tatlı istiyor"* / *"Uyicam"* above) |

<p align="center">
  <img src="https://github.com/user-attachments/assets/9b050986-9fe8-457f-be56-d318c59c138c" width="230" alt="Historical VERA WhatsApp voice note transcription and nutrition query test" />
</p>
<p align="center">
  <sub><em>Historical voice-note test (May 2026): transcription fallback on a short clip, subsequent logging, and a formatting quirk (<code>1 100 g</code>) on a nutrition question.</em></sub>
</p>

---

## 2. Foundations That Actually Made Sense

The early architecture was built on sound software-engineering rules:

* **Canonical vs. Derived Data:** Authoritative records lived in JSON (`weight.json`, `activity.json`, `sleep.json`) and append-only JSONL event logs; `MEMORY.md`, Markdown reports, and CSV previews were strictly derived and never treated as the source of truth.
* **Atomic Writes & Default-Off Safety:** JSON writes used `.tmp` + `rename` (per-file atomicity, not a multi-file ACID transaction). Live network, outbound WhatsApp, Gemini vision, voice transcription, and media downloads stayed **disabled by default** behind explicit environment gates.
* **Explicit Confirmation on Ambiguity:** LLM, vision, and voice layers were meant to produce structured candidates. While historical code still had a path where write-ready text meals could commit directly, ambiguous meals, low-confidence/photo estimates, and the recovered `L2–L4` prototype enforced explicit user confirmation (`evet` / `kaydet`), and opt-out commands (`DUR` / `İPTAL`) always held higher priority.
* **Two-Layer Idempotency:** Separated **transport deduplication** (`provider_delivery_ledger.js`, keyed by provider message ID) from **domain idempotency** (same pending/meal identity protecting against fresh-ID duplicate confirmations).
* **Production Deployment (Anonymized):** Ran on an **Ubuntu 24.04 VPS** (`Node v20.20.2`) behind a **Caddy** reverse proxy routing `/health` and Meta/Twilio/Telnyx webhook endpoints to `vera.service` (`systemd`), separate from the product landing site.

---

## 3. How Good Principles Turned Into Spaghetti

Despite starting with clear rules, successive patches and overlapping AI-assisted development cycles gradually eroded maintainability. By late May / early June 2026, the handoff archive told the story without exaggeration:

<p align="center">
  <img src="https://github.com/user-attachments/assets/f2e86a88-9af7-43c0-bee7-a240f7e82963" width="490" alt="Archive showing 21 VERA backup folders between May 10 and June 1, 2026" />
  <img src="https://github.com/user-attachments/assets/7cb7ecb3-c96f-40aa-aebe-a21999ec0545" width="420" alt="Directory sizes showing reports at ~29.9 MB versus src at ~2.9 MB" />
</p>
<p align="center">
  <sub><em>Historical handoff archive: 21 backup snapshots in three weeks (left) and directory bloat where <code>reports/</code> grew to ~10× the size of <code>src/</code> alongside root-level leftover files (right).</em></sub>
</p>

| Failure Signal | Concrete Evidence from the Archive |
|---|---|
| **Report & Script Inflation** | `reports/` reached **~29.9 MB** (~10× the **~2.9 MB** `src/` directory) with **764** root report files in the final outer archive; `scripts/` grew to **~5.0 MB** packed with single-step `*_guard.js` files and `.bak` leftovers. |
| **Version & Backup Chaos** | **21 backup folders** accumulated in ~3 weeks (`V1.0+` → `V0.1+` → `V0.3+ CLEANING / REBUILD / REBORN / CORTEX` → `V0.5+ T-CORE` → `V0.6` → `V0.7+`), peaking at **~164 MB** for a single full backup. |
| **Docs & Runtime Drift** | Root `README.md` and `AGENTS.md` remained frozen at *"V0.1, no live APIs, no `systemctl`"* while the VPS actively served live webhooks—with `PrivateTmp`/`ProtectSystem`/`ReadWritePaths` removed from `vera.service` after hitting `status=226/NAMESPACE`. |
| **Shell & Migration Debris** | Zero-byte shell/redirect artifacts (`activity_log`, `clarification`, `fallback`, `sleep_end`, `weight_log`, `vera@0.1.0`) and a nested stale `vera/` copy (~3.1 MB) remained inside the project root. |

### Central Processor Growth (`message_processor.js`)

| Snapshot | Lines | Context |
|---|---:|---|
| May 13 (`Step 8B`) | `1,274` | Early pilot baseline (`43`-file literal import closure for two demos) |
| May 17 (`S6`) | `5,348` | Semantic front controller stacked alongside legacy routes |
| May 19 (`T-CORE`) | `6,435` | Lifecycle & structured transaction-planning contracts |
| May 22 (`ORCH3`) | `7,312` | State facade & shadow orchestrator (`137`-file closure across 4 runners) |
| May 23 (`V0.6`) | `8,137` | `RP-13` / `USFG` layered over previous controllers |
| June 9 (outer tree) | `9,615` | **~7.55× growth** (`164`-file closure, `1,371` total files) |

*(Line counts are context, not a quality metric by themselves; the real maintainability failure was overlapping decision owners and conditional route precedence.)*

```mermaid
flowchart LR
  subgraph Intended["Intended Clean Pipeline"]
    I1[WhatsApp Input] --> I2[Semantic Layer]
    I2 --> I3[Deterministic Executor]
    I3 --> I4[Canonical JSON/JSONL]
  end

  subgraph Actual["What Actually Grew"]
    A1[Live Bug] --> A2[Targeted Patch]
    A2 --> A3[New Guard Script]
    A3 --> A4[Audit / Review Report]
    A4 --> A5[New Shadow Layer]
    A5 -.next bug.-> A1
  end
```

---

## 4. Passing Tests vs. Live Reality

Across the May–June 2026 history, scoped test suites kept going green while real user-facing acceptance repeatedly stayed `HOLD` or `FAIL`:

| Checkpoint | Reported Test / Probe Result | Actual Live / Product Outcome |
|---|---|---|
| `S1G` | `18` scenarios (`10` current, `8` known gaps) | Live meal clarification failed |
| `S2` (REBUILD) | `758/758` (`9` known gaps) | One constrained live path passed |
| `S4G.1G` | `910/910` (`6` known gaps) | Relevant live meal flow still failed |
| `S4G.1I` | `912/912` | Core live WhatsApp flow passed (`2` closure checks open) |
| `CORTEX` shadow | `1,020/1,020` source tests | Controlled shadow partial/`HOLD` (`3` `decision_ok`, `5` timeouts) |
| `T-CORE D1/D2` | `1,035` unit tests (`7` known gaps) | `D2` live regression and rollback |
| `ORCH3` | Shadow chain closed | Explicitly marked `TAKEOVER_READY=no` |
| `RP-15B` / `USFG` | `1,057/1,057` → `1,060/1,060` | `RP` live `HOLD`; `USFG` narrow report pass, full matrix `HOLD` |
| **June 9 `B-1`** | **`3/3` provider responses** | **`0/3` validator acceptance** (`enum_invalid=8`, `copy_class_conflict=3`, `required_boolean_missing_or_invalid=2`) |

*(Each row belongs to its own revision and scope—these figures are not cumulative tests.)*

### Deep-Dive Case Study: `S4G.1I` (912/912 Tests Passing, Broken Live)

The most instructive failure happened during a seemingly simple two-turn meal flow:

* **Expected:** `"Kızarmış köfte yedim"` → VERA asks for portion → `"2 adet"` → confirmation card (`evet` to save).
* **Actual:** `"Kızarmış köfte yedim"` → VERA asks for portion → `"2 adet"` → *"Öğünü anladım ama güvenilir kalori tahmini çıkaramadım"* (`invalid_estimate_blocked`).

**Root Cause Chain:**
1. Inside the async WhatsApp pipeline, `tryRepairQuantityCompletionMealEstimate` called `parseMealFallbackRoute(...)` **synchronously**.
2. The sync path could not reach the async live Gemini client (`meal_gemini_async_client_not_supported`) and silently fell back to the mock/template parser.
3. Because *"kızarmış köfte"* was not in `meal_templates.json`, it returned a fallback intent, leaving `hasReliablePositiveMealEstimate` as `false` and triggering the block guard.
4. **Why tests missed it:** `npm test` passed **912/912** because the harness used `withPatchedSemanticParser(...)` to inject a hardcoded successful response for the composed input instead of exercising the real async path.

**Multi-Model Cross-Check & Class-Level Fix:**
* **Gemini** flagged a secondary prompt risk around vague portions.
* **Codex (`S4G.1H`)** proved the composed input worked locally but hit `semantic_mode_mismatch` on the sync path.
* **Claude Code (Sonnet High)** traced the full `sync → mock fallback → template miss → null` chain and exposed why the test suite stayed green.
* **Fix (`S4G.1I`):** Aligned the async pipeline (`tryRepairQuantityCompletionMealEstimateAsync` → `parseMealFallbackRouteAsync`) **without** adding food-specific branches, template entries, or relaxing validation guards. The core live WhatsApp flow passed (`240 kcal / 24 g protein` confirmation and save), while duplicate `"evet"` and isolated `"2 adet"` checks remained open acceptance items.

> **The core takeaway:** *The most dangerous bugs in an agent system are the ones that throw no error—they just silently take the wrong semantic path.*

### Three Additional Architectural Micro-Cases

* **`T-CORE D1/D2` (Placement & Rollback):** Introducing a transaction planner as a conditional *branch* inside the legacy `message_processor.js` meant `1,035` unit tests could pass while older paths retained live authority. Worse, rolling back source code did **not** roll back persistent `pending_actions` / `activeQuestion` runtime state—demonstrating that **code rollback ≠ state rollback**.
* **`SF2 → SF2B` & Diagnostic Isolation (Hidden Side Effects):** A supposedly *read-only* `StateSnapshot` reader called `pending_actions.getPendingActions`, which lazily mutated expired entries on disk. Separately, a non-WhatsApp latency diagnostic harness tripped its isolation guard when a transitive import chain (`visible_copy_live_client → … → datastore`) reached the domain store during import—reinforcing that read purity and import boundaries must be enforced, not assumed.
* **June 9 Final Probe (`V0.7` Open Gate):** On June 9, the final non-WhatsApp `B-1` probe returned **`3/3` provider responses** with **`0/3` validator acceptance**. A follow-up `14`-key strict contract alignment passed `10` targeted source/test guards, with no subsequent live provider or WhatsApp acceptance recorded before the project ended.

---

## 5. Recovered Offline Prototype (`L1–L4`)

Rather than dumping the raw 280 MB archive onto GitHub, this repository preserves a **cleaned, offline, safe-to-run core** derived from the June 9 outer tree and finalized across four recovery commits (November–December 2026):

| Stage | Commit | Scope |
|---|---|---|
| **L1** | `11f22fb` | Establish a working offline runtime baseline (weight, access gate, delivery dedup) |
| **L2** | `4c80e73` | Recover the Turkish meal confirmation lifecycle (`0 → 0 → 1` + interruption fault test) |
| **L3** | `06c86c8` | Complete local WhatsApp-style conversation, daily report, and persistent mock outbox |
| **L4** | `47c57b2` | Validate and lock the legacy VERA prototype (reproducibility, isolation, permissions) |

### Try the Offline Demo

Previously validated on **Node.js `v26.13.1`** (Windows PowerShell) with Node's `--permission` model restricting network access and writes to the synthetic sandbox:

```powershell
npm run test:lock
npm run test:local
npm run local -- reset
npm run local
```

Example synthetic session inside the local CLI:

```text
kilo 92.4
Tavuk dürüm yedim
2 adet
evet
rapor
/giden
/çık
```

Inspect persisted mock replies after exiting, then reset the synthetic state:

```powershell
npm run local -- outbox
npm run local -- reset
npm run local -- outbox
```

**Recorded Offline Acceptance Results:**
* **`0 → 0 → 1` canonical meals:** Initial meal input asks for portion (`0`), `"2 adet"` prepares the draft (`0`, fixture `330/1900 kcal`, `62 g protein`), `"evet"` commits once (`1`).
* **`92.4 kg`** synthetic weight logged; unrecorded activity/sleep fields honestly display *no-data*.
* **`5` persisted `sent_mock` replies** (reset to **`0`** after scoped reset).
* **`5` lock-test groups + `4` local-test groups passing** (scoped regression groups, not cumulative live coverage), with two clean copies producing identical transcripts.
* **Bounded fault injection:** A synthetic interruption between daily write and pending status update suppressed duplicate meal creation on both same-ID redelivery and fresh-ID retry.

---

## 6. What This Failure Taught Me

1. **`Code PASS ≠ Product PASS`:** Mocked or patched test harnesses can hit 100% green while hiding broken async production paths.
2. **Architecture Beats Patches:** Growing counts of guards, shadows, and audit reports are often a symptom of blurred ownership—not system maturity.
3. **Fix the Failure Class, Never the Example:** Refusing to hardcode dish names or relax validation guards kept the `S4G.1I` fix clean and general.
4. **Sync/Async Boundaries Fail Silently:** Every helper inside an async live pipeline must stay async and preserve the injected client context.
5. **Observability & Purity Before Iteration:** Without redacted lifecycle traces and truly side-effect-free read/import boundaries, debugging turns into guesswork.
6. **Know When to Simplify or Stop:** When maintenance overhead overtakes product value and learning speed, freezing the system and extracting the lessons is an engineering decision, not a defeat.

---

## 7. Scope Matrix, What Came Next & My Role

| Category | Details |
|---|---|
| **What is real** | Selected recovered JS domain logic, local validation, clarification/confirmation lifecycle, canonical writes, deterministic daily report, persistent mock outbox |
| **What is simulated** | Synthetic users, example weight/meal values, local WhatsApp-shaped events, mocked semantic estimates, `sent_mock` transport |
| **What is historical** | Live Meta/Twilio/Telnyx/Gemini experiments, voice & photo pipelines, web/trial concepts, `CORTEX` / `T-CORE` / `ORCH` / `USFG` / `SGF` architecture efforts |
| **Not established** | Commercial launch, production-scale concurrency, multi-file ACID transactions, automatic queued-outbox recovery, or real Windows junction testing (host-permission constrained) |

* **Transition to `VERA G`:** Instead of restarting the custom maintenance cycle, I transitioned active day-to-day usage to a much lighter, ready-tool workflow (**VERA G**, maintained as a separate repository/project).
* **Not a Medical or Commercial Product:** VERA was never launched commercially. It is not a doctor, dietitian, or clinical care tool; all historical and fixture calorie/protein figures are approximate estimates.
* **AI-Assisted Engineering & Role:** Developed across multiple AI models and coding environments. I led product vision, architecture boundaries, multi-model root-cause coordination, debugging decisions, and real WhatsApp acceptance testing. Time reflections (including reporting `100+ hours` by May 19) belong to personal retrospective notes rather than formal accounting records.
