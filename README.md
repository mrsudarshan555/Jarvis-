# Jarvis (phone)

The Jarvis circuit-board agent, running entirely on an Android phone: no PC, no server, no Claude Code.

- **Face:** the original [ai-visualizer](https://github.com/jaredrhod/ai-visualizer) faces (board, radial, rain, neural), unchanged, inside a WebView. Pick one in the corner Settings (default: The Circuit Board).
- **Brain:** any OpenAI-compatible API. OpenRouter is preset; Groq, OpenAI, Gemini and a custom base URL are in Settings. Model picker included.
- **Memory:** a plain Markdown vault (the original Jarvis `CLAUDE.md` personality + ai-memory-vault layout). The model reads and writes notes through tools.
- **Voice:** Android speech recognition (Hindi/English). Jarvis speaks with **Gemini voices** (male Charon by default, 30 voices to choose from in Settings -> Voice; needs a Google AI Studio key, falls back to the phone's own voice).
- **Language:** the app is English by default; Settings -> Language switches it (English, Hindi). A new language is one file in `www/js/lang/`.
- **Phone actions:** call, SMS, alarm, timer, torch, open app, volume. The model gets them as tools; `MainActivity.kt` asks for the permissions the first time they are needed. Calls and app launches start right after Jarvis finishes speaking; SMS asks for an on-screen confirmation (can be turned off in Settings -> Phone).

- **Builder (new):** say "make me a cricket score website" and a background coding engine writes it while the code scrolls **live in green** over the screen (corner `</>` icon = overlay off/on; Settings -> Builder to switch the auto-show). Tools: `create_website`, `create_code_project`, `update_website`, `coding_status`, `cancel_coding`, `resume_coding`, `open_website`, `list_websites`, `list_project_files`, `read_website_code`, `project_history`, `delete_website`, `export_project_files`, `import_project_zip`, `create_document` (md / PDF via the print dialog), `open_document`, `list_documents`, `read_document`, and the GitHub ones: `build_apk`, `apk_status`, `install_apk`, `publish_to_github`, `deploy_website` (GitHub Pages).
  - **APK:** the project is pushed to a GitHub repo, GitHub Actions runs `gradle assembleDebug` (same pipeline as this app), and the APK is downloaded and handed to the Android installer. Websites are wrapped into a small WebView app; Android Gradle projects (written by Jarvis or imported with `import_project_zip`) are built as they are. A failing build is fixed by the coding engine and rebuilt, up to twice.
  - **Setup:** Settings -> Builder -> paste a GitHub token (classic, scopes `repo` + `workflow`). Coding works much better with a strong model: set one under "Coding model" (empty = the Brain model). The model must support tool calls.
  - **Safety:** previews open in their own sandboxed WebView on a separate origin without the Jarvis bridge, so a generated site cannot read your keys or use the phone actions.
  - Keep Jarvis open while a job runs (1-4 min for code, 4-10 min for an APK).

## Build

Push to `main`. GitHub Actions builds the APK: Actions tab -> latest run -> Artifacts -> `Jarvis-apk`.

The OpenRouter key goes in the repository secret `KEY_` (Settings -> Secrets and variables -> Actions). It is embedded in the APK only if the repo is private; otherwise enter it in the app (Settings -> Brain). Never commit a key to this repo.

## Licenses

AGPL-3.0, following the upstream projects ai-visualizer, backtalk and ai-memory-vault by Jared Rhodenizer (see `LICENSE-ai-visualizer`). The faces in `app/src/main/assets/www/viz` are the originals plus one `<script src="../../shim.js">` line per face.
