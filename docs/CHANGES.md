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
