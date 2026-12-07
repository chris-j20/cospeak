# Cospeak

Cospeak is a local speech workspace for macOS. Record live dictation, transcribe audio or video, or generate speech from text with a built-in or custom voice. Speech models run on your Mac.

![Cospeak showing a timestamped transcript and notes for a fictional workshop planning meeting](docs/screenshots/transcript.png)

The screenshots use fictional recordings, transcripts and notes.

## Run on macOS

Requires an Apple Silicon Mac with macOS 15 or later, Python 3.13, Xcode with Swift 6, Git, and ffmpeg. If you use Homebrew, install Python and ffmpeg with `brew install python@3.13 ffmpeg`.

```sh
git clone https://github.com/chris-j20/cospeak.git
cd cospeak
./setup.sh
./service.sh
```

Open [Cospeak](http://127.0.0.1:8825/). A new installation opens the model setup screen. Download **Pocket TTS Raven** for English speech generation, **Fluid Speech Mini** for English transcription, or **Fluid Speech Pro** for transcription in 25 languages. Each model is an independent, opt-in download in **Settings → Models**. Remove a model there and download it again whenever you need it. Recordings, transcripts and custom voices stay in your library. The first install downloads and builds native engine dependencies.

**New recording** opens the composer for microphone capture, file transcription, and text to speech. Open a job to play the audio, read or copy the transcript, and export the original audio, text or subtitles when available. The source filter defaults to **Web UI** and can include API jobs. Archive, restore or delete jobs from the detail menu.

### Dictation and meetings

Live dictation shows the last five seconds of microphone levels. Pause and resume to keep multiple takes in one recording. Add notes while the microphone is running. Stop to save and transcribe, or choose **Continue recording** on a finished job to add another take. **Timestamps** can show elapsed time or the local time of day where capture times are available.

![Cospeak recording a fictional voice memo with a live microphone level graph and notes](docs/screenshots/dictation.png)

Audio and notes save to the browser on the recording device as you work. Open Cospeak once while connected so it can cache the workspace for offline use. When the Mac is unreachable, the live transcript preview may be unavailable. You can stop and download the locally saved WAV, or reopen the same browser and let the recording sync when the Mac is available. Keep Cospeak running while recording. Closing or suspending it ends microphone capture and leaves the saved draft available to resume.

### Mac app

With the service running in its own Terminal window, open a second Terminal in the repository and run:

```sh
./mac/build.sh
open build/Cospeak.app
```

The app connects to the service on port 8825. The app and browser share jobs and voices through that service. Unsent drafts and appearance preferences belong to the app or browser where they were created.

Use **Settings → Voices → Add a voice** to upload a reference sample or **Save as voice** from a job's audio. The saved sample has its own copy and is available to the workspace and API. **Settings → Appearance** offers System, Light and Dark with Orange, Green, White and a custom tint.

## Local service and data

The server binds to loopback, on port 8825 by default. Override the browser service port with `COSPEAK_PORT`. If you put a private HTTPS proxy in front of Cospeak, add its bare hostname to `COSPEAK_ALLOWED_HOSTS` (comma-separated) and enforce access at the proxy. Anyone who can reach the service can access its library and API. Live dictation requires localhost or HTTPS and microphone permission.

Back up `data/` with the server stopped. It contains job history, recordings, transcripts and voices. To keep data separately, set `COSPEAK_DATA_DIR` before starting. Logs live under `logs/`, including a log for each model install. `/api/status` reports per-model readiness and `/health` returns success when Raven and at least one transcription model are ready.

Model fetches are pinned in `engines.lock.json` or verified by the upstream Raven preparation script. The Raven build can fall back to a mirrored copy of the exact upstream ONNX Runtime release archive using the original SHA-256. Model downloads require internet and inference runs locally.

## API

**Settings → API** has copyable examples and an OpenAPI link at `/docs`.

```sh
curl http://127.0.0.1:8825/v1/audio/speech \
  -H 'Content-Type: application/json' \
  -d '{"voice":"alba","input":"Hello from Cospeak."}' \
  --output speech.wav

curl http://127.0.0.1:8825/v1/transcription-jobs \
  -F 'file=@recording.m4a' \
  -F 'model=fluid-speech-pro'
```

- `GET /v1/voices` returns IDs for the built-in voice and saved custom voices.
- Speech supports WAV by default or signed 16-bit 24 kHz mono PCM via `response_format`. The response includes `X-Session-Id` and `X-Artifact-Id`.
- Transcription jobs accept `fluid-speech-mini` or `fluid-speech-pro`. Omitting the model selects Mini first when ready, otherwise an available Pro. Poll `GET /v1/transcription-jobs/{id}` for status, text and segments. File limits are 2 GB and four hours.
- `GET /api/jobs?origin=web|api|all` returns the first 40 rows with a cursor for subsequent pages.
- `POST /api/sessions` creates a session for `/v1/audio/transcriptions/live`. The WebSocket starts with JSON containing `session_id`, `encoding: "pcm_s16le"`, `sample_rate: 16000`, and an optional `model`. After `ready`, send mono signed 16-bit little-endian PCM frames. `{"type":"stop"}` saves the audio and starts the final timestamped job.
- `POST /api/voices` can create a custom voice from a saved audio artifact with `artifact_id`, `name`, `start`, `duration` (3–30 seconds), and `consent: true`.

## Verification

```sh
.venv/bin/python -m unittest discover -s tests -v
node --input-type=module --check < static/app.js
node --test tests/*.test.mjs
```

## Credits

- [Pocket TTS Raven](https://github.com/pkalogiros/pocket-tts-raven), MIT. Its voice and model components carry their own upstream licenses. Alba MacKenna's sample via Kyutai tts-voices is CC BY 4.0.
- [Fluid Speech Mini](https://huggingface.co/FluidVoice-Labs/fluid-speech-mini-coreml) and [Fluid Speech Pro](https://huggingface.co/FluidVoice-Labs/fluid-speech-pro-coreml) by FluidVoice, CC BY 4.0.
- [FluidAudio](https://github.com/altic-dev/FluidAudio) for native transcription and Geist under the SIL Open Font License.

## Cosuite

<img src="docs/cosuite.svg" width="48" height="48" alt="Cosuite icon">

Cosuite is a collection of local tools for working with AI agents.

- <a href="https://github.com/chris-j20/coside"><img src="https://raw.githubusercontent.com/chris-j20/coside/main/src/favicon.svg" width="24" height="24" alt="">&nbsp;Coside</a> — Find and resume AI chats, read transcripts side by side, and see activity in a calendar.
- <a href="https://github.com/chris-j20/coop"><img src="https://raw.githubusercontent.com/chris-j20/coop/main/public/coop.svg" width="24" height="24" alt="">&nbsp;Coop</a> — Review messages and commitments, draft replies, and approve agent handoffs from a local inbox.
- <a href="https://github.com/chris-j20/coskill"><img src="https://raw.githubusercontent.com/chris-j20/coskill/main/public/coskill.svg" width="24" height="24" alt="">&nbsp;Coskill</a> — Find, search, and read local agent skills in a Markdown library.
- <a href="https://github.com/chris-j20/codash"><img src="https://raw.githubusercontent.com/chris-j20/codash/main/web/mark.svg" width="24" height="24" alt="">&nbsp;Codash</a> — Monitor local services, open their Tailnet or local links, and start or stop configured macOS services.
