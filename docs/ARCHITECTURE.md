# StonicX: how the project is organised

```
app/src/main/
  java/com/mrsudarshan/jarvis/   Android side (Kotlin)
    MainActivity.kt                WebView host + the JavaScript bridge
    OverlayOrbService.kt           floating orb above other apps
    EdgeGlowView.kt                light-green glow on the four screen edges (follows the orb state)
    live/                          Gemini Live voice: socket, audio engine, foreground service
    HandsControlService.kt, JarvisAccessibilityService.kt, ...   phone / screen control
  assets/www/                    the whole UI (HTML + JS + CSS, no build step)
    index.html                     one page, scripts loaded in this order
    css/shell.css                  base layout    css/theme.css   look & feel layer (icons, settings, chat)
    js/core/                       util, i18n, settings (providers + failover chain), bus (state), vault, persona, registry, app (turn loop)
    js/ai/brain.js                 the Brain: OpenAI-compatible streaming, tools, failover across providers
    js/voice/                      speech (Android STT / Gemini TTS fallback), live (Gemini Live), wake word
    js/ui/                         ui (home, settings), chat, attach, tools-ui, builder-ui
    js/build/                      builder, GitHub, projects, code agent, artifacts, terminal, storage access
    js/device/                     phone, screen, web, skills, tool registration, self-test
    js/lang/                       en.js, hi.js
    orb/                           particle orb used by the floating overlay
    viz/, hands/                   faces and the hand-control stage
tests/run.mjs                    offline tests: node --test tests/
docs/                            CHANGES, COMPARISON, LIVE_VOICE_CHANGES, this file
```

## Rules of the design

* **The Brain does all the work.** Chat, spoken conversations, phone actions, search, notes and building all run in
  `js/ai/brain.js`. There is one shared history, so typed and spoken messages never get out of step.
* **Gemini is only the voice.** With the Live session open, Gemini gets one tool (`ask_brain`) and a role prompt
  (`liveRelay`): it listens, sends the user's words to the Brain, and reads the Brain's reply aloud. A reply to a
  *typed* message is spoken through the same session (`J.live.say`).
* **Several providers at once.** Settings -> Brain lists every provider that has a key. Ticked providers form a chain
  (`J.settings.chain()`): the main one first. If it fails (network, 401/402/403/404/429/5xx) before any text streamed,
  `brain.js` moves to the next one by itself.
* **Orb and edge glow follow the state.** `J.on("state")` in `ui/ui.js` calls the native `overlayState(...)`;
  `OverlayOrbService` forwards it to the orb page (`JarvisOrb.setState`) and to `EdgeGlowView`.
