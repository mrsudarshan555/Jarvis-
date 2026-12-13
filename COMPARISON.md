# Desktop suite vs phone app — 5-round comparison

Date: 2026-12-03 · app `com.mrsudarshan.jarvis` 1.8 (versionCode 8)
Desktop source: `StonicX → StonicX /` (ai-visualizer-main, ai-memory-vault-main, backtalk-main, barehands-main, ai-marketing-skills-main)

Method: read every file in each component, diff the mobile port against it, then fix or adapt each gap for a touch phone. Scores are user-facing capability coverage, not line counts.

| Round | Component | Before | After | Notes |
|---|---|---|---|---|
| 1 | ai-visualizer | 80% | 98% | Board blur fixed, desktop HUD restored, DPR 2.5 |
| 2 | ai-memory-vault | 90% | 95% | Same boot/index/daily-note system, native note tools |
| 3 | backtalk | 82% | 95% | Voice loop, wake word, push-to-talk, music ducking |
| 4 | barehands | 40% | 95% | Original stage on the phone, vault-driven, AI can throw cards |
| 5 | ai-marketing-skills | 20% | 100% | Full pack + skill tools + mandatory priming |
| | **Overall** | **62%** | **96.6%** | |

## Round 1 — ai-visualizer

| Feature | Desktop | Phone 1.8 |
|---|---|---|
| Faces (board, neural, radial, rain) | yes | yes — same HTML, `core.js` is byte-identical |
| State/level/wave feed | `/state` + `/orb` server | `viz/shim.js` maps JBus directly |
| Thinking sound | `assets/thinking.wav` | same file + Settings toggle |
| Face picker | desktop index | Settings → Face, or swipe the home screen left/right |
| Board HUD | fixed desktop geometry | **restored exactly** (34px/56px, desktop fonts) |
| Board sharpness | DPR 1.25 cap | **2.5x cap**, full size; `lq=1` = 1.5x |
| "Lite" | n/a | was a blurry half-size x2 canvas — **removed**, migrated off; now only fewer pixels |
| FPS / diagnostics | desktop debug | `?fps=1` + Settings toggle |

Remaining: desktop-only browser-source mode (`?mode=render&ss=2`) is not needed on a phone.

## Round 2 — ai-memory-vault

| Feature | Desktop | Phone 1.8 |
|---|---|---|
| CLAUDE.md boot identity | yes | yes (phone-adapted) |
| VAULT-INDEX + profile/index | yes | yes |
| Daily notes in monthly folders | yes | yes, same paths |
| Checkpoint/index/consolidation rules | yes | same rules in CLAUDE.md |
| Note access | filesystem | `read_note`, `write_note`, `append_note`, `list_notes`, `search_notes` |
| Startup snapshot | agent reads files | persona loads boot + index + priorities + yesterday + today |
| Storage | files | native vault folder, browser localStorage fallback |
| Skills storage | folder | `Skills/*.md` + `skill_save` |

Remaining: Obsidian-style backlink graph and rename-time link repair (no Obsidian on the phone). Search/list cover retrieval.

## Round 3 — backtalk

| Feature | Desktop | Phone 1.8 |
|---|---|---|
| Sentence streaming voice | yes | yes (`onSentence` → TTS while model streams) |
| Local STT | whisper.cpp | Android `SpeechRecognizer` |
| Voice engine | Kokoro/ElevenLabs | Gemini TTS + Android TTS fallback |
| Hands-free conversation | yes | yes (mic toggles the loop) |
| Interrupt while speaking | key | tap mic |
| Type instead | terminal | quick typebar + full chat page |
| Thinking sound | yes | face sound (`thinking.wav`) |
| Resume last session | config | chat history persisted (`jarvis.history.v1`) |
| Wake word | no (PTT) | **"Hey StonicX"** with Hindi/English variants |
| Push-to-talk | hold key | **hold the mic** (380ms) for one turn; release sends |
| Music ducking | Spotify on macOS | **yes** — transient audio focus ducks music while speech/Live plays |
| Voice console commands | yes | settings in the UI; no spoken console |
| Ask before acting | spoken approvals | SMS confirm + tool safety prompt; not a full approval engine |

Remaining: spoken console commands and a full spoken approve/deny bridge.

## Round 4 — barehands

| Feature | Desktop | Phone 1.8 |
|---|---|---|
| Hand tracking | MediaPipe | same original stage, front camera overlay |
| Glass cards / ring / clap / pinch / force pull | yes | yes — `stage.html` unchanged except shims |
| Notes tree | server `/tree` from folders | `hands-shim.js` builds it from the real vault |
| Note bodies | `/note` | vault read, `0/` prefix mapped |
| Props | `/props` + media folder | **all** shipped props (fireball, glass hands) |
| Assistant state ring | `/orb` from backtalk | JBus state + live waveform |
| Agent pushes cards to stage | `/cmd` | **yes** — `hands_board` tool via the shim command queue |
| Tracker heartbeat | `/state` | answered locally |
| Whole-phone hand control | no (board only) | **yes** — pinch taps, drags/swipes, long-press, types on any app via Accessibility; Home/Back/Recents bar |

Remaining: the tracker/render split (`/state` mirror), which a single phone screen does not need. The interactive core and AI control are at parity, and phone-wide hand touch goes beyond the desktop board.

## Round 5 — ai-marketing-skills

| Feature | Desktop | Phone 1.8 |
|---|---|---|
| 35 principles, funnel, copy, sales letter, email, ads, lead magnets, content, analytics | yes | all 12 files shipped in `www/skills/marketing/` |
| Loaded before writing (AI priming) | SKILL.md instruction | persona rule + `skill_list`/`skill_read` tools |
| Long docs | files read whole | chunked (14k chars) with part numbers |
| Save a new skill | file | `skill_save` → `Skills/<name>.md` |
| Custom vault integration | yes | listed with built-ins in `skill_list` |

At parity; on the phone it is arguably easier because the model must call the tool before writing.

## Fixed in this pass (beyond the five folders)

- Share sheet + `PROCESS_TEXT` now actually land in the chat (JS handler was missing).
- Music ducks while StonicX speaks, via native transient audio focus.
- The AI can throw notes/props/the ring onto the Barehands board (`hands_board`).
- Reopening Hands no longer shows a blank `about:blank` frame.
- Full chat page: streaming, copy, clear, attachments, safe-area composer.
- All runtime permissions asked once at first launch.
- Notification listener, SMS/calendar read, device/network/battery/app info, vibrate, notification settings.
- Self-test doctor in Settings → Tools writes `00 - Inbox/StonicX self-test.md`.
- Global script/promise error capture (visible toast + log instead of silent death).
- Offline test suite: `node --test tests/run.mjs` (8 tests).
- Build moved to compileSdk 35 / AGP 8.7.3 / Gradle 8.9; CI updated.

## Deliberate phone adaptations

- Tap/hands-free instead of hold-key PTT.
- Settings UI instead of spoken console commands.
- In-app vault instead of a filesystem/Obsidian vault.
- Camera overlay instead of a desktop window for barehands.
