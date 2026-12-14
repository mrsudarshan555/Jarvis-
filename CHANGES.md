# fixed-5
- **One explain tool.** `jarvis_explain` and `jarvis_show` are merged into `jarvis_show`: title + lines alone = a quick one-window answer, `steps` = the full scene (3D, graph, map, geometry, timeline, marks). The old name still works as an alias, so old chats do not break. Prompt, routing table and tool guide say "one tool".
- **Accessibility "off again" bug.** The app only asked "is my service object alive right now". When Android had stopped the service (battery manager, swiping the app away) while the switch was still ON, it said "off" and you had to flip the switch. Now: `JarvisAccessibilityService.await()` reads the real switch from Android settings, waits up to 4 s for Android to reconnect it, and every check (screen tools, ink overlay, board over apps, hands) uses it. If the app was given `WRITE_SECURE_SETTINGS` once over adb (`adb shell pm grant com.mrsudarshan.jarvis android.permission.WRITE_SECURE_SETTINGS`) it also flips its own switch off/on to reconnect by itself. If it still cannot, the message says "the switch is ON but Android has not connected it" instead of asking you to switch it on. On OPPO also: lock the app in recents, battery = Unrestricted, allow auto-start, otherwise ColorOS force-stops it and Android switches the service off for real.
- **Windows use the whole screen.** Page text used to count as "busy" so windows were pushed into the empty bottom strip, and older windows were closed to avoid covering text. Now text is only a soft hint; windows are spread from the top to the bottom and only avoid each other, the orb and the marks.
- **Home icons (phone layout).** The phone layout hid every round icon. They are back as one tidy row under the top bar: Brain, Build, Hands, Floating orb, Live camera, Screen share (they glow green when on).
- **Name on the chip.** Bigger: the chip is wider on a portrait phone, gaps between letters tighten first and the letters shrink only if the name still does not fit (up to 90% of the die, minimum 10 px).

# fixed-4: explain tool first, one orb, icons
- **Why only text appeared.** The brain was sent only `jarvis_explain` (title + lines) with every request; `jarvis_show` (3D model, molecule, graph, chart, map, geometry, timeline, steps) had to be found through find_tool, which it almost never did, and `draw` (the bottom-sheet board) was used to "explain", which is why text appeared at the bottom. Now `jarvis_show` is a core tool, described as the first choice for any explanation, `jarvis_explain` is for a single quick line, `draw` is for the board/notes/quiz only, and the system prompt and routing table say so. The brain is told it has 3D models.
- **Orb comes up by itself.** When you leave the app (and "draw over other apps" is allowed) the floating orb starts; it goes away again when you come back, only if it was started this way. `AndroidBridge.setAutoOrb(false)` turns it off (default on).
- **One orb.** An explain scene now starts from the floating orb's position and the floating orb hides while the scene plays, shows again when the scene ends.
- **UI.** Phone chat greeting: your logo (black background removed, on white) replaces the asterisk. Home: round Brain / Build / Chat buttons stacked above the keyboard button (real brain icon back); right column from the bottom: settings, terminal, tools, screen share, floating orb, hands (camera stays top right). Board: the name on the chip shrinks to fit inside the die and the extra trailing dot is gone.
- Tests: 31 pass. Not compiled or run on a phone: the small changes in `MainActivity.kt`, `OverlayOrbService.kt`, `JarvisAccessibilityService.kt` and `InkOverlay.kt` were reviewed by hand only.

# 1.19b: lag fix (Android 9)
- Intro: Skip button on every step, 260 particles at 1x density (was 850 at 2x), speech waits capped (2.5s start / 3.5s end).
- Home defaults to the circuit board face in light mode once (perfV2); all backdrop-filter blur removed.
- Transcript box now sits at the bottom of the home screen. Phone chat theme is green (dark/light). Phone top bar has Tools, Terminal, Settings icons.

# Phone UI, coding agent, self-learning
- **Two layouts.** TV (landscape, default) and a portrait phone UI with a Claude-style chat (markdown, code blocks with Copy, tool chips, drawer with saved chats). Switch with the button, Settings, or by saying "phone mode / TV mode" (`set_layout`). New `js/layout.js`, `js/md.js`, `js/chats.js`, `css/phone.css`.
- **Files and shell like Termux.** New `js/fs.js` + `FsBridge.kt`: `fs_*` tools, `shell_run`, `shell_python`, `shell_install`. Needs "All files access" (Settings > Files card) for phone storage; `~` goes through the Termux engine (update it in Code Setup: `code_server.py` has new `/exec` and `/fsx`).
- **Self-extending.** `tool_create`, `tool_alias_add`, `tool_list_custom`, `tool_delete` (`js/customtools.js`): Jarvis can add shell/recipe/prompt tools and nicknames on request; saved in the vault.
- **Auto-learn.** `js/learn.js` saves durable facts from the chat by itself (no secrets), `learn_now`; switch in Memory tab.
- Fixed: native terminal output was always empty. "JARVIS" -> "StonicX" in tool error strings.
- Tests: 31 pass (`node --test tests/agent.mjs tests/run.mjs`). MainActivity.kt not compiled, nothing run on a phone.

# Agent brain fixes (memory, tool knowledge, API keys)
- **Chat memory.** The model now gets 40 earlier messages (was 24) word for word, plus a short digest of everything older (up to 160 stored messages, older ones folded into a rolling digest instead of being dropped). A turn that is interrupted (you spoke again) or fails is saved too, with a note, so the next message still has context; before, it vanished. The tools used in a turn are kept beside the answer (`tools` field, not shown on the chat screen) and sent back as `[tools used: ...]`. Voice (Gemini Live) lines now go into the same history, and a Live session starts with a recap of the conversation. Today's daily note is loaded into the prompt (only yesterday's was). If the model runs out of tool rounds it now ends with a short report instead of silence. A model that once rejected tools is retried after 10 minutes instead of never.
- **Tool knowledge.** New `js/toolguide.js`: other names (English, Hindi, Hinglish) and a use-when line for about 150 tools; a routing table in every system prompt; `list_my_tools` ("what can you do"). `find_tool` used to delete every Hindi letter from the query and could only match English words in the descriptions; it now reads Devanagari and searches the other names. To teach the agent a new tool or nickname, add one line to `HINTS`.
- **API keys.** `api_key_guide(provider)` knows where to create a key for about 18 providers (page, menu path, key prefix, base address) and how to look up unknown ones; `api_key_save` stores a key the user gave in Settings (never echoes it). The prompt has the step-by-step flow (open page, guide taps, user copies, save, test).
- `jarvis_explain` is now one of the tools sent with every request.
- Tests: 25 pass (`node --test tests/run.mjs`), 3 new. Nothing was compiled or tried on a phone.

# ink phase 5b
- Resting orb (settled beside the windows, or alone with nothing on screen) eases down to about 58% size; it keeps full size while the question bubble or typing is on. Cursor is smaller too (0.4 instead of 0.5, ring 21px).

# ink phase 5 (reference look + map + geometry)
- Cards, caption, speech bubble: deep green (same colours as the reference frames), bright green edge and soft green glow all round, only slightly see-through (GLASS.a 0.88) so the page shows faintly behind. The grey wash is gone.
- Orb: no dark disc behind it any more, normal blending, so it is the bright green dotted see-through sphere on any page.
- Cursor: the small orb inside a ring of four turning arcs with three ticks, and a white pen pin pointing at the real spot.
- New card kind `map`: pins that drop in, a dashed route with km between each pair, degree grid; city names work without coordinates (about 100 big cities), anything else as {name, lat, lon}. No map tiles, so it works offline.
- New card kind `geometry`: a shape that draws itself with sides, angles, perimeter and area. Shapes: triangle (a,b,c), right triangle (a,b), equilateral triangle, square, rectangle, circle, pentagon..octagon, polygon (n, side).
- jarvis_show accepts both kinds (junk dropped). Offline tests: 22 of 22 pass. Demo scenes: tests/ink-demo4.html?s=f (map), s=g and s=h (geometry).

# ink phase 4 (smooth look, your own orb)
- The LED-dot globe/cursor is gone: the app's own JARVIS particle orb (orb/orbj.html, loaded as orbj.html?ink=1) is the globe, the cursor and the resting companion. It follows idle / thinking / speaking.
- Orb is deeper: in ink mode it gets a soft dark disc behind it (readable on white pages) and the deeper green palette. Other users of orbj.html (home board) are unchanged.
- Windows, bubble, caption and "Clear all" are light see-through glass (iOS style): tinted translucent body, top sheen, hairline edge. The background of each is drawn once into a cached canvas and only copied per frame (no per-frame blur), so no lag. Change how clear it is at run time: {op:'glass', a:0.5} (lower = more transparent).
- 3D windows (molecule, black hole, atom, planet, helix, cube) are real shaded three.js scenes (the orb's three.min.js), one shared renderer.
- Graph, chart, steps, timeline, marks and tags are smooth vector art; font is Inter/Noto Sans Devanagari (Hindi works).
- Demo: tests/ink-demo4.html?s=a|b|c|d|e (&dark=1 for a dark page). Tests: node --test tests/run.mjs (21 pass).

# Unreleased (JARVIS ink layer, phase 3: drag, four more window kinds, the globe coming back to rest)

- **Drag windows.** Hold a window's title bar and move it. `InkOverlay` puts a tiny touch window on each title bar (`d:<id>`), sends `dragstart`, `drag` (finger distance in dp) and `dragend`; the page moves the window and reports the new spot, which moves the touch window with it. The window is clamped to the screen, comes to the front and glows brighter while held. While you drag (and for 6 s after), the scene does not clear itself. In a desktop browser the mouse does the same.
- **Four new window kinds** in `jarvis_show` (`kind`): `molecule` (ball-and-stick, turning, with labels; water, co2, methane, ammonia, oxygen), `graph` (`fn`, optional `fn2`, `xmin`/`xmax`; the curve draws itself left to right with a bright head), `chart` (up to 6 bars that grow, with values) and `steps` (numbered steps typed one after another).
- **Formula reader for graphs** is a small hand-written parser (+ - * / ^, x, pi, e, sin cos tan asin acos atan sqrt abs ln log exp floor, implicit `2x`). It never uses `eval` and returns nothing for anything else, in which case the window says it cannot plot that.
- **Last scene of the GIF.** When the steps are done the reticle turns back into the LED globe and flies to a calm spot next to where the cursor was (away from windows, marks, text and the caption) and rests there, breathing. Tapping the globe clears everything, like Clear all.
- Test without a phone: `tests/ink-demo3.html?s=a|b|c` (molecule, graph + chart, steps + mark). `node --test tests/run.mjs`: 20 pass.
- Checked in a phone-size browser with frames and a mouse drag; not on a real phone. Not compiled here: the new `dragListener` in `InkOverlay.kt` was reviewed by hand only.
- Still open: map and geometry windows; `molecule` has five fixed molecules; fonts/looks on a real phone screen are untested.

# Unreleased (JARVIS ink layer, phase 2: marks on the real screen, three window kinds, tappable close)

- New tool `jarvis_show` (steps play in order: window / mark / caption). `jarvis_explain` still works as before.
- **Marks on the real screen.** The cursor flies to a line and draws it with its tip: hand-drawn teal underline, circle or box (glow + bright core), then a solid teal tag with a hard shadow lands in three pixel steps ("the key bit"). The brain only names the words; `InkScreen.kt` finds them in the accessibility tree and returns one box per line (per-character bounds on Android 8+, whole-view bounds otherwise). Text that is not on screen is skipped and the tool result says which. Marks fade out when the page scrolls (service now listens to `typeViewScrolled`).
- **Three window kinds:** `text` (as in phase 1), `model` (a software-rendered 3D model dithered into LED cells, turning, with drifting labels tied to its parts by dotted leaders; presets blackhole, atom, planet, water, helix, cube) and `timeline` (the line draws itself, dots land one by one with their year and a typed line).
- **Several windows at once.** A new window goes to the calmest spot (away from page text, marks, tags and other windows). If nothing fits without covering something, the oldest window leaves first.
- **Tappable x and "Clear all · N".** The big layer still takes no touch. The page reports its tap spots (`hits`); `InkOverlay` puts one tiny transparent accessibility window on each and sends `tap` back. Clear all appears with two or more windows.
- **Calm space from the real screen.** `InkScreen.busyRects` sends the boxes of visible text with every explain command, so windows keep off what you are reading.
- **Fonts bundled** (SIL OFL, licences next to them): Doto for headings, Martian Mono for text, in `www/ink/fonts/`.
- Caption pill now wraps to two lines instead of cutting off. Bridge: `AndroidBridge.inkNote()`.
- Test without a phone: `tests/ink-demo2.html` (marks use the same job the accessibility service does, via DOM ranges). `node --test tests/run.mjs` has two new tests (18 pass).
- Not compiled here (no Android build): `InkScreen.kt`, the touch windows in `InkOverlay.kt` and the service hooks were reviewed by hand only. If the first build shows an error, send it over.
- Still open: windows cannot be dragged on the phone (the tap windows are small buttons only); `ink3d` models are presets (the model can also pass its own `parts` in the engine, not exposed in the tool yet); other card kinds (molecule, map, math) and the GIF's last scene (globe settling next to the cursor).

# Unreleased (JARVIS ink layer, phase 1 of the Roamies "Explains anything" look)

- New see-through, touch-through layer `InkOverlay` (full-screen WebView over any app, home screen included). The look and the animation are all JavaScript in `www/ink/ink.js`; Kotlin only opens the window, queues commands until the page is ready and removes it when the page reports the screen is empty.
- Scene as in the GIF: the LED-dot globe floats in, the question forms a pixel speech bubble (dots fly out of the globe, the text types, voice bars jump), the bubble crumbles to dust, the globe turns into the HUD reticle and flies to a window that dissolves in on free space, then types the heading and bullets with the reticle riding the caret. A caption pill types at the bottom.
- New tool `jarvis_explain` (title, 2-5 short lines, optional question and caption, hold seconds). It clears itself after the hold time (default 20 s) or when the next one starts. Bridge: `AndroidBridge.inkRun(json)` and `inkHide()`; service: `runInk`, `hideInk`.
- Test without a phone: open `tests/ink-demo.html` in a browser (phone-size window).
- Not in this phase yet: tappable close/Clear all, marks on the real screen text, 3D model, timeline, the other card types (phases 2 and 3). Cards are placed with `StonicInk.busy(rects)`; feeding it from the accessibility tree comes in phase 2.
- Not compiled here (no Android build): `InkOverlay.kt` copies the pattern of `ExplainOverlay.kt`.

# Unreleased (JARVIS cursor, "shows you how" like the Roamies GIF)

- New `AiCursor` replaces the old LED box (`GuideOverlay` is gone). It draws what the Roamies desktop app draws: the LED-dot globe with its lit heart turns into JARVIS's HUD reticle (four ring arcs, corner ticks, a lit heart, a tick at the tip), glides to its target along a curve with an LED trail, presses (ripple + LED burst) and only then does the real tap.
- Every touch action StonicX performs now goes through it: tap_text, tap_element, tap_xy, swipe (the cursor drags along the swipe), scroll (it drags too) and type_text (it goes to the field first). If the cursor can't open, the action still runs.
- "Shows you how" (`point_at_screen`): the globe flies to the button, a hand-drawn double teal ring is pencilled round it, a small tag names it (new `label` argument, defaults to the element's own text), a caption pill reads the step, and the cursor keeps clicking the spot until you really tap it. The next step flies on from there, like the GIF.
- It only needs the accessibility service (no extra permission) and never takes touches. It hides itself for a moment while StonicX looks at the screen. It fades out about 3 seconds after the last action.
- Switch: `AndroidBridge.setAiCursor(false)` turns the cursor off for taps (default on); "shows you how" is unaffected.

# Unreleased (explains anything, over any app)

- New `ExplainOverlay`: the `draw` board (cards, charts, timelines, flows, tables, quizzes, mind maps, photos) now slides up as a bottom sheet over whatever app you are in. It only covers the lower 68% of the screen and does not take touches outside itself, so the app above stays usable. Drag handle, Done and x close it.
- `draw` picks the place by itself: inside StonicX when StonicX is on screen, over the other app when it is not. The new `over_apps` argument forces either. Over apps the drawing stays until you tap Done (keep is on unless the tool says otherwise); each beat is still spoken as its marks appear.
- `draw/board.html` is the same page in both places. When the native `StonicHost` bridge exists it talks to Kotlin instead of a parent page, and gets bottom-sheet styling.
- If screen access is off and StonicX is in the background, the tool tells the assistant to explain out loud and ask you to switch on StonicX under Settings > Accessibility.
- Quiz answers and list ticks made on the sheet are forwarded to the same handlers as the in-app board.
- Bridge: `isForeground()`, `showBoardOverApps(json)`, `hideBoardOverApps()`. Accessibility service: `showExplain`, `hideExplain`.

# v1_19 changes (live draw-and-explain over any app)

- New `DrawOverlay`: tap DRAW on the floating orb, or Settings > Try me out > Draw & explain. A transparent accessibility layer appears over the current app with Pen, Circle and Arrow tools, four colours, Undo, Clear and Explain.
- The screen is captured before the layer opens, so the picture stays clean. Explain crops just the marked area (the arrow tip for arrows, the circled box for circles), sends that crop to the vision model, speaks the answer, logs it, and shows it in a bubble over the app you came from. Tap the bubble to close it.
- `draw_on_screen` tool lets the assistant open the layer by voice; `J.roamies.explainDraw` handles the answer and bubble. The floating orb has a DRAW chip; the orb default size is 176dp so six chips fit.
- Android 11+ is required for the screenshot; screen access must be on.
- Build: versionCode 19 / versionName 1.19.

# v1_18 changes (the full Roamies feature list, phone edition)

The 19 requested features
- Circle & info: `circle_info` takes a screenshot, puts it on the board, the user draws a circle or arrow, and only that crop goes to the vision model for an answer.
- Weather visuals: `weather_visual` shows a live Open-Meteo card (temperature, feels-like, humidity, wind, next hours, five days) and speaks one summary, in °F for US places.
- Browser/app control: `app_task` opens an app and runs a small screen agent (read elements, tap text, type, scroll, wait) until the visible goal is done. `filmora` is the Filmora/colour-grading preset.
- Close apps: `close_app` opens App info, taps Force stop and confirms.
- AI-to-AI: `send_to_ai` opens ChatGPT, Gemini, Claude or Grok with a full prompt pre-filled and copied to the clipboard.
- Floating orb: drag-and-throw physics with a particle burst in the orb, plus a HIDE chip.
- Hide/show: `hide_assistant` and a launcher shortcut send StonicX to the background; the orb or icon brings it back.
- AI crew: JARVIS 3D Globe, StonicX/Roamies board, GlazOS, AI Girl, Sarah, Adrian, Rita X and Ultren faces; `crew` switches them and the Brain/memory stay the same. Character size setting (fit/large/small).
- Voice: Reply mode voice+text / text only; Download voices (Android TTS data) and Voice settings buttons; "Hey Roamies" wake words.
- Local models: Local model provider preset and `local_model` tool for any OpenAI-compatible endpoint on 127.0.0.1 (no terminal needed inside StonicX).
- Shortcuts: dynamic launcher shortcuts for Circle, Ask, Focus, Orb and Hide.
- Try me out: Settings home previews capabilities (voice test, screen-control check, Miami weather, Filmora, agent picker) with Skip for now.
- Also: API keys, auto-listen, personalization, files/commands and AI video editing (Filmora) are wired into the same tool list.

Build
- versionCode 18 / versionName 1.18.

# v1_17 changes (no narration, Roamies on the phone)

Voice
- StonicX no longer narrates between tool calls. Text streamed in a round that ends in tool calls is dropped; only the final answer is shown and spoken. The persona also forbids "let me check" filler.
- Final answers appear when the round completes, so speech starts a beat later than before but never says working notes.

Roamies merge (phone edition)
- Memory: commitments, repeating reminders and durable facts in `js/rstore.js`, mirrored to `Memory/Roamies.md` in the vault.
- Background agents: `send_agent`, `schedule_job` and friends run full agent loops with their own workspace folder under `Agents/`, report back, can ask a question and be told more.
- Focus blocks watch the foreground app through the screen tools and nudge on distracting apps.
- The board overlay (`draw/board.html`): cards, notes, circles, arrows, lists, tables, mind maps, timelines, photos, bar/line charts, flows, quizzes, compare grids, steps and code; it also shows the tappable commitments list, plans and the focus timer.
- Tool aliases: web_search/web_fetch, open, read/list/search/write_file, run_command, see_photo, skills (use/save/forget/install), MCP connections, desktop tools mapped to the phone's screen tools, diagnostics and about.
- End-to-end encrypted sync of commitments and facts through a connected folder (PBKDF2 + AES-GCM).
- Vault can now delete a note (used by forget_skill).
- Status pill under the top bar shows running agents, focus time, news and overdue items.

Build
- versionCode 17 / versionName 1.17.

# v1_16 changes (home clean-up, bundled skills, floating orb, standalone terminal)

Home
- Removed the vertical portrait UI, big Listen button and center mic. The center story box is now the tap-to-speak control.
- Bottom-left keyboard button; right-side stack is Settings (bottom), Terminal above it, Tools above Terminal. Left side is Chat, Brain and Build only.
- Corner icons ride the board fly-through instead of floating in place.
- Board corner orb now uses the supplied `/orb/orbj.html` + `three.min.js` assets, recolored Jarvis green.
- Settings home is grouped into AI & Code, Assistant and System cards; tabs stay hidden on the home screen. Face remains last.
- The terminal is a standalone full-screen page, not a Settings tab.

Skills
- Downloaded 34 more skills from ponytail, hallmark, impeccable, ui-ux-pro-max, diagram-design, Scrapling, Onyx and last30days; bundled library is now 83 skills.
- Bundled `skills/imported.zip` syncs into Termux/OpenCode once after the engine starts. Skill list shows the full library in a scroll area.
- Skill front matter names are made unique so uploads never overwrite each other.

Floating orb
- New `OverlayOrbService`: green WebView orb above other apps, draggable, edge-snapping, resizable, with Mute, Build, Code and Terminal controls.
- Requires Android “Display over other apps” permission; Settings → Floating orb starts/stops it.

Build
- versionCode 16 / versionName 1.16.

# v1_12 changes (Project memory, phone folders, camera save)

- Project registry: evidence-based discovery of Builder projects, OpenCode workspace and authorized phone folders; completion/active/paused/planned status survives rescans; project history is remembered.
- Persistent profile: preferred name Sudarshan, language and notes; also written to USER-PROFILE.md in the vault.
- Android SAF file access: user picks a folder once, permission is persisted, then list/read/write/mkdir/rename/copy/move/delete/search work inside that folder only. No broad storage bypass.
- SAF delete asks for confirmation; file list shows size and modification time.
- Camera: captured photos are saved to Pictures/StonicX on Android 9, MediaStore on Android 10+, and the exact path is returned in chat.
- Long pasted text becomes an attachment chip with a full preview; chat copy supports whole transcript or last reply.
- 34 imported UI/motion/accessibility/mobile/writing skills are bundled; runtime skill discovery now finds 57 skills.
- Vertical story UI option, larger home controls, and settings toggle.
- Offline tests: 11/11 pass (SAF copy/move and project history included).

# v1_11 changes (skills, vertical UI, long paste)

- Imported skill library, long-paste chips, full-chat copy, vertical story UI.

# v1_10 changes (Persistent memory, visible coding, Artifacts + GitHub)

- Chat transcript now survives WebView reloads / app kills (`stonicx.log.v1`).
- Running OpenCode jobs and their terminal output are restored; auto-resume when the engine is back.
- Builder live-code overlay sits above chat/settings; builder start/file/done steps are logged in chat.
- Code agent auto-opens the Code terminal so OpenCode work is visible.
- New Artifact tools: `publish_artifact`, `update_artifact`, `read_artifact`, `open_artifact`, `list_artifacts`.
  Any website/app can be one self-contained HTML file and is previewed live beside chat; later edits republish the same artifact.
- Artifact live preview uses the bridge-free `preview.jarvis.local` origin.
- GitHub token connect UI in Settings → Builder; artifacts can publish publicly to GitHub Pages (`publish_artifact_github`).
- Version 1.10.

# v1_9 changes (StonicX rebrand + Code engine)

Branding
- Full user-facing rename Jarvis -> StonicX (launcher label, strings, chat, settings, docs, share sheet, notifications, accessibility messages). Old internal package/keys stay for update compatibility.
- New StonicX launcher icon generated from the supplied logo, all mipmap densities.
- Settings and saved CLAUDE.md migrate old Jarvis names/wake words once; old wake aliases still work.

Code tab (Termux + OpenCode)
- New Code tab: install/start the local engine, run OpenCode coding jobs, stream the log, stop jobs, inspect projects/files, open previews, add MCP servers, import/install skills, and fix failed Builder jobs with "Fix with OpenCode".
- Termux RUN_COMMAND bridge with one-time permission request; deploys `code_server.py` into `~/.stonicx-code`, starts it on 127.0.0.1:47821, and supports generic Termux commands.
- Code Setup syncs the app's coder provider, base URL, model and keys into OpenCode; GitHub token also configures the GitHub MCP and git credentials.
- Every agent run gets a mandatory skill preflight and the installed skills list before writing code.
- Skill import is idempotent: zip folder names become clean skill names, flat `skills/*.md` packs are split into individual skills, and re-import no longer creates `-2` duplicates.
- Fixed job streaming with unbuffered pipes and made health/providers non-blocking even when `opencode` is slow.

Build
- version 1.9; `build-apk.sh` now publishes `StonicX-latest.apk` and `StonicX-<version>.apk`.

# v1_8 changes (desktop suite port)

Home screen (circuit board face)
- BLUR FIXED for real: the old "Lite" mode rendered the face at half size and stretched it x2. Lite is now a true performance mode (fewer pixels at full size); saved Lite:true settings are migrated off once.
- Desktop HUD geometry restored (top/left 56px, desktop font sizes) with a small-screen media query only for tiny landscape phones.
- Canvas renders at up to 2.5x device pixel ratio (was capped at 2, then silently dropped to 1.25). ?lq=1 = 1.5x performance mode.
- New Voice settings: face thinking sound on/off, FPS counter.
- Swipe the home screen left/right to switch faces without opening Settings.

Barehands (hands)
- New top-right hand button opens the original barehands stage (glass cards, hand tracking, clap/pinch/force-pull) in a camera-enabled overlay.
- No Python server on the phone: hands-shim.js answers /config, /tree, /note, /props, /orb, /state and /cmd from the app's own vault and voice bus.
- Your Markdown notes appear as cards; props include the fireball and glass hands.
- The AI can drive the board with the new hands_board tool ("throw this note on the board", props, the ring, clear/reset); desktop /cmd parity via a command queue.
- Closing and reopening Hands no longer leaves a blank frame.

Hands touch (whole phone)
- New TOUCH button inside Hands: your hand becomes a finger over ANY app, not just the board.
- Pinch = tap; pinch-and-drag = swipe/scroll; hold = long-press; tap a keyboard key with a pinch to type; Home/Back/Recents/Stop floating bar.
- Uses the existing StonicX screen-control Accessibility service (switch it on once in Settings → Accessibility); floating camera preview via a camera foreground service, screen stays on while controlling.
- Happy path: Hands → TOUCH → (first time allow Accessibility) → pinch to tap app icons, scroll, type anywhere. Stop from the small bar or the notification.

Chat page
- New top-left chat button: full conversation, streaming replies, timestamps, copy last reply, clear chat, attachments (camera/photo/file) with chips, keyboard send, safe-area composer.
- Mic: tap = hands-free conversation, hold 380ms = push-to-talk one-shot (release sends), same as the desktop hold-key feel.

Skills / marketing
- Jared Rhodenizer's full marketing pack (35 principles, funnel, copywriting, sales letters, email, ads, lead magnets, content, analytics) is built in.
- skill_list / skill_read / skill_save tools; the persona tells StonicX to load jareds-takes + the matching playbook BEFORE any marketing work. Long skills are read in parts.

Wake word + doctor
- "Hey StonicX" wake word while the app is open and idle (Hindi + English variants, name-only starts the conversation, name + command answers in one breath). Pauses for TTS, Live voice, camera, settings, background.
- Settings -> Tools -> Run self-test: bridge, brain, voice, mic, camera, notifications, screen control, vault, model server, face and chat history, then writes a diagnostic note to 00 - Inbox.
- Global script/promise error capture now leaves a visible trail instead of dying silently.

Phone / native
- All permissions asked once at first launch; notification listener (recent notifications), share-sheet + process-text intents, SMS read, calendar read, device/network/battery/app info, vibrate, open notification settings.
- Share sheet / "process text" now actually lands in the chat: shared text is prefilled and shared files/pictures join the attachment tray.
- Music ducks while StonicX speaks or Live voice plays (transient audio focus), then comes back.

Build
- compileSdk 35, AGP 8.7.3, Gradle 8.9 (CI updated); version 1.8.
- Offline test suite: node --test tests/run.mjs (settings migration, wake matching, i18n, vault, hands shim, skills, self-test, repo wiring).

# v1_6 changes

Builder (coding engine)
- Settings -> Builder: own Coding provider, Base URL (Custom), several Coding keys (one per line, rotate on 429/402/401), Coding model, and "look at the finished page" switch.
- Gemini fix: its OpenAI-compatible stream has no tool-call `index` -> calls were merged into one broken call. Also Gemini 3 `thought_signature` is sent back. Same fix in brain.js (chat).
- Real error shown: "The API refused the request (HTTP 422) [message from the API]" instead of "No response came back".
- Auto-fixes provider quirks: max_tokens too large / max_completion_tokens / tool_choice / temperature -> retries without them.
- Empty answer from the model is reported (and retried twice).
- Cut-off code: file saved as far as it arrived, model is told to continue with the new append_file tool; finish is refused while an HTML/JSON file is visibly cut.
- After a website is built: phone-sized screenshot -> vision model -> VERDICT OK/BROKEN -> one fix round.

Home screen (circuit board face)
- Canvas up to 2x pixel ratio (was 1.25); drops back to 1.25 by itself on a slow phone.
- Text/orb minimum sizes and margins reduced for phone screens.
- NOTE: Settings -> Voice -> "Lite" renders everything at half size and scales it x2 (blurry, big text). Keep it OFF.

Other
- MainActivity.kt: new bridge `shotProject` (hidden WebView screenshot).
- build.yml: contents: write + a Release with the APK on every build (key file path: config.local.js).

# v1_7 additions
- "+" button next to the typing box: Camera, Photo, File. Pictures are sent to the model as images (set a Vision model in Settings -> Tools if your chat model cannot see), text/code/.docx files as text, PDF = first 5 pages as pictures. Up to 5 attachments; they also go with a spoken message.
- Long messages: when the API cuts the connection or answers 413/"too long", the request is retried, then sent again with less earlier chat (4 levels). The real reason (e.g. "Failed to fetch · request 340 KB") is shown. Old chat messages are saved shortened (8000 chars max).
- build.yml: every push -> APK -> new Release "StonicX build N" (Latest) with Jarvis-build-N.apk and the commit message.

Hands touch v1 is compiled in the signed 1.8 APK (versionCode 8) and copied to Download/Jarvis-1.8.apk.

## Step 1 — floating orb, screen share, live camera icons
- New round icons (top right, left of Hands): floating orb, live camera (long-press flips front/back), screen share. They glow green when on. (`js/share.js`)
- Screen share: `ScreenShareService` (MediaProjection) sends ~1 JPEG frame/second into the Gemini Live session.
- Live camera: `CameraShareService` (Camera2) sends ~1 JPEG frame/second into the Gemini Live session.
- `GeminiLiveClient.sendVideoFrame` / `LiveService.sendFrame` carry the frames (realtimeInput.video).
- Floating orb: the button now starts/stops `OverlayOrbService` (it was never wired to any button) and hides the app so the orb floats over other apps.
- Manifest: FOREGROUND_SERVICE_MEDIA_PROJECTION + two new services.

## Step 2 — the Roamies look (JARVIS LED globe), shows-you-how pointer
- NEW face "JARVIS (LED)" (default): the Roamies hero, a globe of glowing LED dots with a lit heart, rippling with the voice, sweeping while thinking, with the projector line under it (`viz/faces/people/jarvis.js` ported unchanged).
- FIX: the six pixel faces (AI Girl, Sarah, Adrian, Rita X, Ultren, GlayOS) never opened: a misplaced quote in each `viz/faces/<name>/index.html` redirect was a JS syntax error (black screen).
- Floating orb now shows the LED globe (`orb/ledorb.html`, transparent) and follows the live conversation (listening / thinking / speaking / voice level) through `LiveService.orbSink`.
- Shows-you-how: new tool `point_at_screen` draws a pulsing LED ring + corner brackets + caption around a real button in any app (`GuideOverlay.kt`, touch-through) and waits until the user taps it (accessibility `typeViewClicked`). Also `clear_pointer`.

## 1.20 (on fixed-5)
- Phone top bar balanced: one button left (3-dot menu), one right (new chat).
- 3-dot menu: chats, tools, terminal, build, brain, memory, settings, orb, artifact, copy, clear.
- Orb removed from the icon row (Tools icon there instead); orb is also a tool (`orb`).
- Board face restored behind the chat in phone mode (it was hidden); (DPR cap unchanged).
- New tools: about_roamies, orb, set_wake_name, whats_new. Untested on device; no Kotlin changed.
