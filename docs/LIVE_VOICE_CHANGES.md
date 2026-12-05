# Jarvis v1.4 – Gemini Live voice (ported from Mayra)

## What Mayra does (read from its source) and what Jarvis now does the same way
| Topic | Mayra | Jarvis (live/ package) |
|---|---|---|
| URL | `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=KEY` | same |
| Setup message | `setup{model, system_instruction, generation_config{response_modalities:[AUDIO], speech_config.voice_config.prebuilt_voice_config.voice_name, temperature 0.6}, tools[{functionDeclarations}]}` | same, + `input_audio_transcription` / `output_audio_transcription` (see assumptions) |
| Audio in | AudioRecord VOICE_COMMUNICATION, 16 kHz mono PCM16, 640 byte (20 ms) chunks, AEC + NS + AGC, base64 in `realtimeInput.audio` `audio/pcm;rate=16000` | same |
| Audio out | AudioTrack 24 kHz mono PCM16, USAGE_MEDIA, buffer max(min*8, 96000), queue + flush, finish after 8 idle cycles (turn done) / 40 | same |
| Turn taking | server VAD, mic stream never "ends"; `interrupted` flag flushes the player | same |
| Echo | 150 ms mic mute after playback; mic not streamed while speaking over the loudspeaker; voice barge-in only with a headset (amp > 0.25 for 4 frames) | same, plus tap-the-mic to interrupt |
| Tools | `toolCall.functionCalls` -> run -> `tool_response.function_responses[{id,name,response}]` | same, executed by JS `J.brain.runTool` |
| Reconnect | 500 ms delay, endless; session renewed every 9 min | 500 ms, then growing delay, max 6 tries, then a real error; 9 min renewal |
| Errors | key (400/401/403, "API key"), quota (429), model (1008 + "not found") | same classes, shown with real text; model failure tries the other Live model |

## Files added
- app/src/main/java/com/mrsudarshan/jarvis/live/GeminiLiveClient.kt
- app/src/main/java/com/mrsudarshan/jarvis/live/LiveAudioEngine.kt
- app/src/main/java/com/mrsudarshan/jarvis/live/LiveService.kt
- app/src/main/assets/www/js/live.js
- app/src/main/res/values-hi/strings.xml
- LIVE_VOICE_CHANGES.md

## Files changed
- MainActivity.kt (Bridge: liveStart/liveStop/liveInterrupt/liveToolResult/liveSendText/liveStatus; sink; permission result)
- AndroidManifest.xml (permissions + LiveService with microphone|mediaPlayback)
- app/build.gradle.kts (okhttp 4.12.0, version 1.4 / code 5)
- res/values/strings.xml (notification texts)
- js/brain.js (exports toolList, runTool), js/settings.js (liveModel, AIza keys saved for voice), js/speech.js (no TTS in Live mode),
  js/app.js (mic button), js/ui.js (Brain key paste, Voice tab), js/lang/en.js + hi.js, index.html (live.js)

## Assumptions (Mayra is unclear or silent here)
1. Mayra does not request transcripts in setup but parses them; Jarvis requests them. If the server rejects that field the client retries once without it.
2. `run_tool` takes `args_json` (a string) in Live, because Gemini rejects an OBJECT without properties. Any other such parameter is sent as a JSON string and parsed back.
3. Tools run in the WebView (existing executor). If the screen is off or the page is gone, a tool call is answered with an error after 60 s; the voice session itself keeps running.
4. Quota errors are fatal immediately (Mayra retries silently in some paths).
5. Model names `gemini-3.8-live` and `gemini-3.1-flash-live-preview` are copied from Mayra unchanged.
