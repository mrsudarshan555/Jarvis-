# Jarvis (phone)

The Jarvis circuit-board agent, running entirely on an Android phone: no PC, no server, no Claude Code.

- **Face:** the original [ai-visualizer](https://github.com/jaredrhod/ai-visualizer) faces (board, radial, rain, neural), unchanged, inside a WebView. Pick one in the corner Settings (default: The Circuit Board).
- **Brain:** any OpenAI-compatible API. OpenRouter is preset; Groq, OpenAI, Gemini and a custom base URL are in Settings. Model picker included.
- **Memory:** a plain Markdown vault (the original Jarvis `CLAUDE.md` personality + ai-memory-vault layout). The model reads and writes notes through tools.
- **Voice:** Android speech recognition (Hindi/English) and text-to-speech. Gemini Live is planned as an optional next step.

## Build

Push to `main`. GitHub Actions builds the APK: Actions tab -> latest run -> Artifacts -> `Jarvis-apk`.

The OpenRouter key goes in the repository secret `KEY_` (Settings -> Secrets and variables -> Actions). It is embedded in the APK only if the repo is private; otherwise enter it in the app (Settings -> Brain). Never commit a key to this repo.

## Licenses

AGPL-3.0, following the upstream projects ai-visualizer, backtalk and ai-memory-vault by Jared Rhodenizer (see `LICENSE-ai-visualizer`). The faces in `app/src/main/assets/www/viz` are the originals plus one `<script src="../../shim.js">` line per face.
