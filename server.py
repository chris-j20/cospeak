"""Cospeak's local API and native speech workers."""
import asyncio
import contextlib
import json
import math
import os
import shutil
import signal
import sys
import time
import wave
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware

import audio
import store as S

ROOT, DATA = S.ROOT, S.DATA
MAX_UPLOAD = 2 * 1024**3
MAX_DURATION = 4 * 3600
CHUNK_SECONDS = 60
ASRModel = Literal['fluid-speech-mini', 'fluid-speech-pro']
Model = Literal['raven', 'fluid-speech-mini', 'fluid-speech-pro']
active_sessions = {}
active_transcriptions = set()
recording_writes = set()


@contextlib.contextmanager
def using_session(identity):
    require_session(identity)
    active_sessions[identity] = active_sessions.get(identity, 0) + 1
    try:
        yield
    finally:
        active_sessions[identity] -= 1
        if not active_sessions[identity]:
            del active_sessions[identity]


class NativeWorker:
    def __init__(self, name, command):
        self.name, self.command = name, command
        self.process = None
        self.lock = asyncio.Lock()
        self.state, self.error = 'loading', None
        self.log = None

    def installed(self):
        return (ROOT / 'models' / f'.{self.name}-installed').is_file()

    async def reply(self, timeout=300):
        async def read():
            while True:
                line = await self.process.stdout.readline()
                if not line:
                    raise RuntimeError(f'{self.name} stopped. It will restart automatically.')
                try:
                    return json.loads(line)
                except json.JSONDecodeError:
                    continue
        return await asyncio.wait_for(read(), timeout)

    async def start(self):
        async with self.lock:
            if not self.installed() or (self.process and self.process.returncode is None):
                return
            self.state, self.error = 'loading', None
            if self.log:
                self.log.close()
            self.log = open(ROOT / 'logs' / f'{self.name}.log', 'ab', buffering=0)
            try:
                self.process = await asyncio.create_subprocess_exec(
                    *self.command, cwd=ROOT, stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=self.log, limit=16 * 1024**2)
                result = await self.reply()
                if not result.get('ready'):
                    raise RuntimeError(result.get('error', 'Model could not load'))
                self.state = 'ready'
            except Exception as error:
                self.state, self.error = 'error', str(error)
                await self.stop()

    async def call(self, payload):
        async with self.lock:
            if self.state != 'ready' or not self.process or self.process.returncode is not None:
                raise RuntimeError(f'{self.name} is {self.state}. {self.error or "Please wait for the model to load."}')
            try:
                self.process.stdin.write((json.dumps(payload) + '\n').encode())
                await self.process.stdin.drain()
                result = await self.reply(timeout=1200)
            except BaseException:
                # A timed-out reply must never be mistaken for the next request's result.
                self.state = 'error'
                await self.stop()
                raise
            if result.get('error'):
                raise RuntimeError(result['error'])
            return result

    async def stop(self):
        if self.process and self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), 5)
            except asyncio.TimeoutError:
                self.process.kill()
                await self.process.wait()
        if self.log:
            self.log.close()
            self.log = None

    def status(self):
        if not self.installed():
            return {'state': 'missing', 'error': None}
        state = self.state
        if self.process and self.process.returncode is not None:
            state = 'error'
        return {'state': state, 'error': self.error}


tts = NativeWorker('raven', [sys.executable, str(ROOT / 'tts_worker.py'), str(DATA / 'voices')])
recognizers = {
    model: NativeWorker(model, [str(ROOT / 'native/.build/release/SpeechWorker'),
                                str(ROOT / 'models' / model), model.rsplit('-', 1)[1]])
    for model in ('fluid-speech-mini', 'fluid-speech-pro')
}
workers = {tts.name: tts, **recognizers}
asr_install_lock = asyncio.Lock()
installs = {}
install_tasks = {}
removing_models = set()


def recognizer(model=None, *, require_ready=False):
    worker = recognizers[model] if model else next(
        (worker for worker in recognizers.values() if worker.status()['state'] == 'ready'),
        next((worker for worker in recognizers.values() if worker.installed()), next(iter(recognizers.values()))))
    if require_ready and worker.status()['state'] != 'ready':
        raise HTTPException(503, 'Choose a ready transcription model in Settings → Models.')
    return worker


def model_status():
    return {model: installs.get(model) or worker.status() for model, worker in workers.items()}


async def install_model(model):
    process = None
    try:
        async with asr_install_lock if model in recognizers else contextlib.nullcontext():
            installs[model] = {'state': 'installing', 'error': None}
            with (ROOT / 'logs' / f'install-{model}.log').open('wb') as log:
                process = await asyncio.create_subprocess_exec(
                    '/bin/bash', str(ROOT / 'scripts/install-model.sh'), model, cwd=ROOT,
                    stdout=log, stderr=log, start_new_session=True)
                if await process.wait():
                    raise RuntimeError('Download or build did not finish. Check the network and try again.')
            if model == 'raven':
                seed_voice()
            installs.pop(model)
            await workers[model].start()
    except asyncio.CancelledError:
        if process and process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            await process.wait()
        raise
    except Exception as error:
        installs[model] = {'state': 'install-error', 'error': str(error)}
    finally:
        install_tasks.pop(model, None)


def require_session(identity):
    if not S.one('SELECT id FROM sessions WHERE id=?', (identity,)):
        raise HTTPException(404, 'Session not found.')


def require_artifact(identity, session_id=None):
    item = S.get_artifact(identity)
    if not item or (session_id and item['session_id'] != session_id):
        raise HTTPException(404, 'Item not found in this session.')
    return item


def artifact_path(item):
    path = (DATA / item['file']).resolve()
    if not path.is_relative_to(DATA) or not path.is_file():
        raise HTTPException(404, 'Audio file not found.')
    return path


def continuation_times(source):
    boundaries = []
    while source['metadata'].get('live'):
        recorded = source['metadata'].get('continuations')
        if recorded is not None:
            return [*recorded, *reversed(boundaries)]
        source = S.get_artifact(source['parent_id']) if source['parent_id'] else None
        if not source or not source['metadata'].get('live'):
            break
        boundaries.append(source['duration'])
    return list(reversed(boundaries))


def recording_clock(source):
    metadata = source['metadata']
    if 'clock_anchors' in metadata:
        return metadata['clock_anchors']
    if started := metadata.get('captured_at'):
        return [{'offset': 0, 'at': started, 'estimated': True},
                *({'offset': boundary, 'at': None} for boundary in continuation_times(source))]
    return []


def publish_artifact(item):
    result = {key: value for key, value in item.items() if key != 'file'}
    if item['file']:
        path = artifact_path(item)
        result['file_size_bytes'] = path.stat().st_size
        with wave.open(str(path)) as file:
            result['sample_rate'] = file.getframerate()
            result['channels'] = file.getnchannels()
            result['bit_depth'] = file.getsampwidth() * 8
        result['format'] = 'WAV'
    elif item['text'] is not None:
        result['file_size_bytes'] = len(item['text'].encode())
        result['character_count'] = len(item['text'])
        result['word_count'] = len(item['text'].split())
    return result


def seed_voice():
    sample = ROOT / 'vendor/pocket-tts-raven/voices/example.wav'
    if sample.exists() and not S.one('SELECT id FROM voices WHERE id=?', ('alba',)):
        shutil.copyfile(sample, DATA / 'voices/alba.wav')
        with wave.open(str(sample)) as source:
            duration = source.getnframes() / source.getframerate()
        S.execute('INSERT INTO voices VALUES (?,?,?,?,?,?)',
                  ('alba', 'Alba', 'A clear, relaxed starting voice.', duration,
                   'Alba MacKenna / Kyutai tts-voices, CC BY 4.0', S.now()))
    S.execute("INSERT OR IGNORE INTO settings VALUES ('default_voice','alba')")


async def supervise():
    while True:
        await asyncio.gather(*(worker.start() for worker in workers.values()
                               if worker.name not in install_tasks and worker.name not in removing_models))
        await asyncio.sleep(10)


def checkpoint_path(identity):
    return DATA / 'jobs' / f'{identity}.json'


def save_checkpoint(identity, value):
    path = checkpoint_path(identity)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value))
    temporary.replace(path)


async def transcribe_job(job):
    with using_session(job['session_id']):
        active_transcriptions.add(job['id'])
        try:
            await run_transcription(job)
        finally:
            active_transcriptions.remove(job['id'])


async def run_transcription(job):
    asr = recognizer(job['model'])
    source = require_artifact(job['source_id'])
    identity, duration = job['id'], job['duration']
    path = checkpoint_path(identity)
    checkpoint = json.loads(path.read_text()) if path.exists() else {'offset': 0, 'tokens': [], 'chunks': [], 'elapsed_seconds': 0}
    S.update_job(identity, status='running', error=None)
    started = time.monotonic()
    work_file = DATA / 'tmp' / f'{identity}.wav'
    try:
        while checkpoint['offset'] < duration:
            latest = S.one('SELECT status FROM jobs WHERE id=?', (identity,))
            if not latest or latest['status'] == 'cancelled':
                return
            offset = checkpoint['offset']
            end = min(duration, offset + CHUNK_SECONDS)
            # One second of context on both sides; each token belongs to one central window.
            left, right = max(0, offset - 1), min(duration, end + 1)
            await asyncio.to_thread(audio.slice_wav, artifact_path(source), work_file, left, right)
            reply = await asr.call({'path': str(work_file)})
            result = reply['result']
            tokens = []
            for token in result.get('tokenTimings') or []:
                start, stop = token['startTime'] + left, token['endTime'] + left
                if offset <= (start + stop) / 2 < end:
                    tokens.append({'text': token['token'], 'start': round(max(0, start), 3),
                                   'end': round(min(duration, max(stop, start + 0.001)), 3)})
            if result['text'].strip() and not result.get('tokenTimings'):
                tokens.append({'text': ' ' + result['text'].strip(), 'start': offset, 'end': end})
            checkpoint['tokens'].extend(tokens)
            checkpoint['chunks'].append({'start': offset, 'end': end, 'text': result['text'],
                                         'processing_seconds': result['processingTime']})
            checkpoint['offset'] = end
            checkpoint['elapsed_seconds'] = checkpoint.get('elapsed_seconds', 0) + time.monotonic() - started
            started = time.monotonic()
            save_checkpoint(identity, checkpoint)
            S.update_job(identity, progress=end / duration, processed_seconds=end)
            await asyncio.sleep(0)  # Live requests can use the recognizer between file chunks.
        if S.one('SELECT status FROM jobs WHERE id=?', (identity,))['status'] == 'cancelled':
            return
        segments = audio.tokens_to_segments(checkpoint['tokens'], continuation_times(source))
        text = ''.join(token['text'].replace('▁', ' ') for token in checkpoint['tokens']).strip()
        S.artifact(job['session_id'], 'text', 'Transcript', parent_id=source['id'], text=text,
                   complete_job=identity, metadata={'model': job['model'], 'segments': segments,
                                      **({'language': 'en'} if job['model'] == 'fluid-speech-mini' else {}),
                                      'elapsed_seconds': round(checkpoint['elapsed_seconds'], 2),
                                      'processing_seconds': round(sum(c.get('processing_seconds', 0) for c in checkpoint['chunks']), 2),
                                      'source_duration': duration, 'empty': not bool(text)})
    except asyncio.CancelledError:
        latest = S.one('SELECT status FROM jobs WHERE id=?', (identity,))
        if latest and latest['status'] != 'cancelled':
            S.update_job(identity, status='queued')
        raise
    except Exception as error:
        S.update_job(identity, status='failed', error=str(error))
    finally:
        work_file.unlink(missing_ok=True)


async def dispatch_jobs():
    while True:
        jobs = S.many("SELECT * FROM jobs WHERE status='queued' AND kind='transcription' ORDER BY created_at")
        job = next((job for job in jobs if recognizer(job['model']).status()['state'] == 'ready'), None)
        if job:
            await transcribe_job(job)
            continue
        await asyncio.sleep(0.5)


@asynccontextmanager
async def lifespan(app):
    S.initialize()
    (ROOT / 'logs').mkdir(exist_ok=True)
    seed_voice()
    for metadata in (DATA / 'live').glob('*.json'):
        try:
            saved = json.loads(metadata.read_text())
            finish_live_recording(metadata.stem, saved['session_id'], recovered=True,
                                  model=saved.get('model'), origin=saved.get('origin', 'unknown'))
        except Exception:
            # Keep both the audio and its sidecar if recovery needs another attempt.
            continue
    tasks = [asyncio.create_task(supervise()), asyncio.create_task(dispatch_jobs())]
    yield
    tasks.extend(install_tasks.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await asyncio.gather(*(worker.stop() for worker in workers.values()))


app = FastAPI(title='Cospeak', version='0.1.0', lifespan=lifespan,
              description='Local speech generation, transcription, and custom voices on your Mac.')
app.add_middleware(TrustedHostMiddleware, allowed_hosts=['127.0.0.1', 'localhost',
                   *filter(None, os.environ.get('COSPEAK_ALLOWED_HOSTS', '').split(','))])


class BodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        headers = dict(scope['headers'])
        limit = MAX_UPLOAD + 1024**2 if b'multipart/form-data' in headers.get(b'content-type', b'') else 1024**2
        try:
            length = int(headers.get(b'content-length', b'0'))
        except ValueError:
            return await JSONResponse({'detail': 'Invalid Content-Length.'}, 400)(scope, receive, send)
        if length > limit:
            return await JSONResponse({'detail': 'Upload limit is 2 GB.'}, 413)(scope, receive, send)
        if limit > 1024**2 and length + 512 * 1024**2 > shutil.disk_usage(DATA).free:
            return await JSONResponse({'detail': 'The Mac needs more free disk space for this upload.'}, 507)(scope, receive, send)
        total = 0
        async def limited_receive():
            nonlocal total
            message = await receive()
            total += len(message.get('body', b''))
            if total > limit:
                raise HTTPException(413, 'Request is too large.')
            return message
        await self.app(scope, limited_receive, send)


app.add_middleware(BodyLimit)


def valid_origin(origin, host):
    return not origin or origin in (f'http://{host}', f'https://{host}')


@app.middleware('http')
async def boundary(request: Request, call_next):
    if request.method not in ('GET', 'HEAD', 'OPTIONS') and not valid_origin(
            request.headers.get('origin'), request.headers.get('host')):
        return JSONResponse({'detail': 'Use this service from its own page or your project backend.'}, 403)
    response = await call_next(request)
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'no-referrer'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Cache-Control'] = 'no-store' if request.url.path.startswith(('/api/', '/v1/')) else 'no-cache'
    return response


@app.exception_handler(ValueError)
async def invalid_audio(request, error):
    return JSONResponse({'detail': str(error)}, 422)


@app.get('/api/status')
def status():
    engines = {'tts': tts.status(), 'stt': recognizer().status()}
    return {'status': 'ready' if all(e['state'] == 'ready' for e in engines.values()) else 'starting',
            'engines': engines, 'models': model_status(), 'service': 'Cospeak',
            'queued': S.one("SELECT count(*) AS n FROM jobs WHERE status IN ('queued','running')")['n'],
            'max_upload_bytes': MAX_UPLOAD, 'max_duration_seconds': MAX_DURATION}


@app.get('/health')
def health():
    result = status()
    return JSONResponse(result, status_code=200 if result['status'] == 'ready' else 503)


@app.post('/api/models/{model}/install', status_code=202)
async def start_install(model: Model):
    worker = workers[model]
    if model not in install_tasks and model not in removing_models and worker.status()['state'] in ('missing', 'error'):
        installs[model] = {'state': 'waiting', 'error': None}
        install_tasks[model] = asyncio.create_task(install_model(model))
    return model_status()[model]


def remove_model_files(model):
    if model == 'raven':
        directory = ROOT / 'vendor/pocket-tts-raven/models'
        for suffix in ('onnx', 'bin', 'model', 'npy'):
            for path in directory.glob(f'*.{suffix}*'):
                path.unlink()
    else:
        directory = ROOT / 'models' / model
        if directory.exists():
            shutil.rmtree(directory)
    (ROOT / 'models' / f'.{model}-installed').unlink(missing_ok=True)


@app.delete('/api/models/{model}', status_code=204)
async def remove_model(model: Model):
    if model in install_tasks or model in removing_models:
        raise HTTPException(409, 'Wait for the current model setup to finish.')
    job_model = 'pocket-tts-raven' if model == 'raven' else model
    if S.one("SELECT 1 FROM jobs WHERE model=? AND status IN ('queued','running') LIMIT 1", (job_model,)):
        raise HTTPException(409, 'Finish the jobs using this model before removing it.')
    worker = workers[model]
    removing_models.add(model)
    installs[model] = {'state': 'removing', 'error': None}
    worker.state = 'removing'
    try:
        async with worker.lock:
            await worker.stop()
            await asyncio.to_thread(remove_model_files, model)
        worker.state, worker.error = 'loading', None
    except OSError as error:
        worker.state, worker.error = 'error', 'Model files could not all be removed.'
        raise HTTPException(500, worker.error) from error
    finally:
        installs.pop(model, None)
        removing_models.remove(model)
    return Response(status_code=204)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


class SessionCreate(StrictModel):
    title: str = Field(default='Untitled session', min_length=1, max_length=120)


class TextCreate(StrictModel):
    text: str = Field(min_length=1, max_length=200000)
    parent_id: str | None = None
    label: str = Field(default='Text', max_length=180)


class SpeechCreate(StrictModel):
    input: str = Field(min_length=1, max_length=100000)
    voice: str | None = None
    model: Literal['pocket-tts-raven', 'tts-1'] = 'pocket-tts-raven'
    response_format: Literal['wav', 'pcm'] = 'wav'
    speed: float = 1
    session_id: str | None = None
    parent_id: str | None = None


@app.get('/api/sessions')
def sessions():
    return S.session_list()


@app.post('/api/sessions', status_code=201)
async def create_session(payload: SessionCreate):
    return S.session(payload.title.strip() or 'Untitled session')


@app.get('/api/sessions/{identity}')
def get_session(identity: str):
    result = S.session_detail(identity)
    if not result:
        raise HTTPException(404, 'Session not found.')
    result['artifacts'] = list(map(publish_artifact, result['artifacts']))
    return result


@app.patch('/api/sessions/{identity}')
async def rename_session(identity: str, payload: SessionCreate):
    require_session(identity)
    S.execute('UPDATE sessions SET title=?,updated_at=? WHERE id=?', (payload.title.strip(), S.now(), identity))
    return get_session(identity)


@app.delete('/api/sessions/{identity}', status_code=204)
async def delete_session(identity: str):
    require_session(identity)
    if active_sessions.get(identity):
        raise HTTPException(409, 'Finish recording, uploading, or processing this session before deleting it.')
    artifacts, jobs = S.delete_session(identity)
    remove_saved_files(artifacts, jobs)
    for sidecar in (DATA / 'live').glob('*.json'):
        try:
            recording = json.loads(sidecar.read_text())
        except (OSError, ValueError):
            continue
        if recording.get('session_id') == identity:
            sidecar.with_suffix('.wav').unlink(missing_ok=True)
            sidecar.with_name(sidecar.stem + '-preview.wav').unlink(missing_ok=True)
            sidecar.unlink(missing_ok=True)
    return Response(status_code=204)


def remove_saved_files(artifacts, jobs):
    for artifact_id in artifacts:
        folder = DATA / 'artifacts' / artifact_id
        if folder.exists():
            shutil.rmtree(folder)
    for job_id in jobs:
        checkpoint_path(job_id).unlink(missing_ok=True)
        checkpoint_path(job_id).with_suffix('.tmp').unlink(missing_ok=True)
        (DATA / 'tmp' / f'{job_id}.wav').unlink(missing_ok=True)


def auto_title(identity, title):
    S.execute("UPDATE sessions SET title=? WHERE id=? AND title='Untitled session'", (title[:80], identity))


@app.post('/api/sessions/{identity}/text', status_code=201)
async def add_text(identity: str, payload: TextCreate):
    require_session(identity)
    if not payload.text.strip():
        raise HTTPException(422, 'Enter some text first.')
    if payload.parent_id:
        require_artifact(payload.parent_id, identity)
    auto_title(identity, payload.text.strip().splitlines()[0])
    return publish_artifact(S.artifact(identity, 'text', payload.label, text=payload.text.strip(), parent_id=payload.parent_id))


async def receive_upload(file, destination, limit=MAX_UPLOAD):
    size = 0
    try:
        with open(destination, 'wb') as output:
            while block := await file.read(1024**2):
                size += len(block)
                if size > limit:
                    raise HTTPException(413, 'File exceeds the upload limit.')
                if shutil.disk_usage(DATA).free < 256 * 1024**2:
                    raise HTTPException(507, 'The Mac needs more free disk space for this upload.')
                output.write(block)
        if not size:
            raise HTTPException(422, 'This file is empty.')
        return size
    except BaseException:
        Path(destination).unlink(missing_ok=True)
        raise
    finally:
        await file.close()


async def import_audio(session_id, file):
    with using_session(session_id):
        return await receive_audio(session_id, file)


async def receive_audio(session_id, file):
    started = time.monotonic()
    identity = S.new_id()
    folder = DATA / 'artifacts' / identity
    folder.mkdir()
    original, normalized = folder / 'original', folder / 'audio.wav'
    try:
        size = await receive_upload(file, original)
        duration = await audio.probe(original)
        if duration and duration > MAX_DURATION:
            raise HTTPException(422, 'Audio may be up to four hours long.')
        duration = await audio.normalize(original, normalized, duration=MAX_DURATION + 1)
        if duration < 0.1 or duration > MAX_DURATION:
            raise HTTPException(422, 'Audio must be between 0.1 seconds and four hours long.')
        name = Path(file.filename or 'Recording').name[:180]
        auto_title(session_id, Path(name).stem)
        return S.artifact(session_id, 'audio', name, file=str(normalized.relative_to(DATA)),
                          duration=duration, identity=identity,
                          metadata={'original_name': name, 'original_file': str(original.relative_to(DATA)), 'bytes': size,
                                    'elapsed_seconds': round(time.monotonic() - started, 2)})
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise


@app.post('/api/sessions/{identity}/audio', status_code=201)
async def upload_audio(identity: str, file: UploadFile = File(...)):
    require_session(identity)
    return publish_artifact(await import_audio(identity, file))


@app.get('/api/artifacts/{identity}/audio')
def get_audio(identity: str):
    item = require_artifact(identity)
    if item['kind'] != 'audio':
        raise HTTPException(422, 'This item is text.')
    return FileResponse(artifact_path(item), media_type='audio/wav', filename=f'{identity}.wav', content_disposition_type='inline')


@app.delete('/api/artifacts/{identity}', status_code=204)
async def delete_artifact(identity: str):
    item = require_artifact(identity)
    if S.one('SELECT id FROM artifacts WHERE parent_id=? LIMIT 1', (identity,)):
        raise HTTPException(409, 'This block has follow-up outputs. Delete those end blocks first.')
    if active_sessions.get(item['session_id']) or S.one(
            "SELECT id FROM jobs WHERE source_id=? AND status IN ('queued','running') LIMIT 1", (identity,)):
        raise HTTPException(409, 'Finish or cancel processing before deleting this block.')
    jobs = S.delete_artifact(identity)
    remove_saved_files([identity], jobs)
    return Response(status_code=204)


@app.get('/api/artifacts/{identity}/download')
def download(identity: str, format: Literal['txt', 'json', 'srt', 'vtt', 'wav', 'mp3', 'original'] = 'txt'):
    item = require_artifact(identity)
    if item['kind'] == 'audio':
        if format == 'original' and item['metadata'].get('original_file'):
            path = (DATA / item['metadata']['original_file']).resolve()
            if not path.is_relative_to(DATA):
                raise HTTPException(404)
            return FileResponse(path, media_type='application/octet-stream', filename=item['metadata']['original_name'])
        if format != 'wav':
            raise HTTPException(422, 'Use format=wav or format=original for audio.')
        return FileResponse(artifact_path(item), media_type='audio/wav', filename=f'{item["id"]}.wav')
    if format == 'json':
        body, mime = json.dumps(publish_artifact(item), ensure_ascii=False, indent=2), 'application/json'
    elif format in ('srt', 'vtt'):
        segments = item['metadata'].get('segments')
        if segments is None:
            raise HTTPException(422, 'Subtitle export needs a timestamped transcript.')
        body, mime = audio.subtitles(segments, format), 'text/vtt' if format == 'vtt' else 'text/plain'
    elif format == 'txt':
        body, mime = item['text'], 'text/plain'
    else:
        raise HTTPException(422, 'Choose txt, json, srt, or vtt for text.')
    return Response(body, media_type=mime, headers={'Content-Disposition': f'attachment; filename="{identity}.{format}"'})


def voice_list():
    default = S.one("SELECT value FROM settings WHERE key='default_voice'")['value']
    return [{**row, 'is_default': row['id'] == default, 'audio_url': f'/api/voices/{row["id"]}/audio'}
            for row in S.many('SELECT * FROM voices ORDER BY created_at')]


@app.get('/api/voices')
@app.get('/v1/voices')
def voices():
    return voice_list()


@app.get('/api/voices/{identity}/audio')
def voice_audio(identity: str):
    if not S.one('SELECT id FROM voices WHERE id=?', (identity,)):
        raise HTTPException(404, 'Voice not found.')
    return FileResponse(DATA / 'voices' / f'{identity}.wav', media_type='audio/wav')


class VoiceFromAudio(StrictModel):
    artifact_id: str
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default='', max_length=1000)
    start: float = Field(default=0, ge=0, allow_inf_nan=False)
    duration: float = Field(default=12, ge=3, le=30, allow_inf_nan=False)
    consent: Literal[True]


@app.post('/api/voices', status_code=201)
async def save_voice(payload: VoiceFromAudio):
    if not payload.name.strip():
        raise HTTPException(422, 'Enter a voice name.')
    source = require_artifact(payload.artifact_id)
    if source['kind'] != 'audio':
        raise HTTPException(422, 'Choose an audio item for the voice sample.')
    duration = min(payload.duration, source['duration'] - payload.start)
    if duration < 3:
        raise HTTPException(422, 'Choose at least three seconds of clean speech from one person.')
    identity = S.new_id()
    path = DATA / 'voices' / f'{identity}.wav'
    with using_session(source['session_id']):
        await audio.normalize(artifact_path(source), path, start=payload.start, duration=duration, rate=24000)
    try:
        S.execute('INSERT INTO voices VALUES (?,?,?,?,?,?)',
                  (identity, payload.name.strip(), payload.description.strip(), duration, 'User-provided sample', S.now()))
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return next(item for item in voice_list() if item['id'] == identity)


class VoiceEdit(StrictModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default='', max_length=1000)
    is_default: bool = False


@app.patch('/api/voices/{identity}')
def edit_voice(identity: str, payload: VoiceEdit):
    if not payload.name.strip():
        raise HTTPException(422, 'Enter a voice name.')
    if not S.one('SELECT id FROM voices WHERE id=?', (identity,)):
        raise HTTPException(404, 'Voice not found.')
    S.execute('UPDATE voices SET name=?,description=? WHERE id=?', (payload.name.strip(), payload.description, identity))
    if payload.is_default:
        S.execute("UPDATE settings SET value=? WHERE key='default_voice'", (identity,))
    return voices()


@app.delete('/api/voices/{identity}', status_code=204)
async def delete_voice(identity: str):
    if identity == 'alba':
        raise HTTPException(409, 'Keep Alba as the built-in starting voice.')
    if not S.one('SELECT id FROM voices WHERE id=?', (identity,)):
        raise HTTPException(404, 'Voice not found.')
    async with tts.lock:
        S.execute('DELETE FROM voices WHERE id=?', (identity,))
        S.execute("UPDATE settings SET value='alba' WHERE key='default_voice' AND value=?", (identity,))
        (DATA / 'voices' / f'{identity}.wav').unlink(missing_ok=True)
        for path in (DATA / 'voices/.cache').glob(f'{identity}.wav.*'):
            path.unlink(missing_ok=True)
    return Response(status_code=204)


@app.post('/api/studio/voices', status_code=201, include_in_schema=False)
async def upload_voice(file: UploadFile = File(...), name: str = Form(min_length=1, max_length=80),
                       start: float = Form(default=0, ge=0, allow_inf_nan=False),
                       duration: float = Form(default=12, ge=3, le=30, allow_inf_nan=False),
                       consent: bool = Form(...)):
    if not consent:
        raise HTTPException(422, 'Confirm you have permission to use this voice.')
    session_id = S.session('Voice sample')['id']
    try:
        source = await import_audio(session_id, file)
        return await save_voice(VoiceFromAudio(artifact_id=source['id'], name=name, start=start,
                                               duration=duration, consent=True))
    finally:
        remove_saved_files(*S.delete_session(session_id))


async def synthesize(payload, origin):
    if payload.speed != 1:
        raise HTTPException(422, 'Raven currently supports speed=1 only.')
    if not payload.input.strip():
        raise HTTPException(422, 'Enter text to speak.')
    if tts.status()['state'] != 'ready':
        raise HTTPException(503, 'Pocket TTS Raven needs to be ready in Settings → Models.')
    voice_id = payload.voice or S.one("SELECT value FROM settings WHERE key='default_voice'")['value']
    voice = S.one('SELECT * FROM voices WHERE id=?', (voice_id,))
    if not voice:
        raise HTTPException(404, 'Voice not found. Use GET /v1/voices to list voice IDs.')
    session_id = payload.session_id
    if session_id:
        require_session(session_id)
    else:
        session_id = S.session(payload.input.strip()[:70])['id']
    if payload.parent_id:
        parent = require_artifact(payload.parent_id, session_id)
        if parent['kind'] != 'text':
            raise HTTPException(422, 'Speech needs a text source.')
        if parent['text'] != payload.input:
            raise HTTPException(422, 'Save edited text as a new step before generating speech from it.')
    else:
        parent = S.artifact(session_id, 'text', 'Text', text=payload.input)
    with using_session(session_id):
        job = S.create_job(parent, kind='speech', origin=origin, model='pocket-tts-raven', status='running')
        identity = job['id']
        folder = DATA / 'artifacts' / identity
        path = folder / 'audio.wav'
        try:
            folder.mkdir()
            result = await tts.call({'text': payload.input, 'voice': f'{voice_id}.wav', 'output': str(path)})
            item = S.artifact(session_id, 'audio', f'Speech · {voice["name"]}', parent_id=parent['id'],
                              identity=identity, file=str(path.relative_to(DATA)), duration=result['duration'],
                              complete_job=identity,
                              metadata={'model': 'pocket-tts-raven', 'voice_id': voice_id, 'voice_name': voice['name'],
                                        'elapsed_seconds': round(result['elapsed'], 2)})
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            S.update_job(identity, status='failed', error='Speech generation stopped. Try again from the source text.')
            raise
        return item


@app.post('/api/speech', status_code=201)
async def speech(payload: SpeechCreate):
    try:
        return publish_artifact(await synthesize(payload, 'api'))
    except RuntimeError as error:
        raise HTTPException(503, str(error)) from error


@app.post('/api/studio/speech', status_code=201, include_in_schema=False)
async def studio_speech(payload: SpeechCreate):
    try:
        return publish_artifact(await synthesize(payload, 'web'))
    except RuntimeError as error:
        raise HTTPException(503, str(error)) from error


@app.post('/v1/audio/speech')
async def compatible_speech(payload: SpeechCreate):
    try:
        result = await synthesize(payload, 'api')
    except RuntimeError as error:
        raise HTTPException(503, str(error)) from error
    path = artifact_path(result)
    headers = {'X-Session-Id': result['session_id'], 'X-Artifact-Id': result['id']}
    if payload.response_format == 'pcm':
        with wave.open(str(path)) as file:
            return Response(file.readframes(file.getnframes()), media_type='audio/pcm', headers=headers)
    return FileResponse(path, media_type='audio/wav', filename='speech.wav', headers=headers)


class TranscribeCreate(StrictModel):
    artifact_id: str
    model: ASRModel | None = None


def enqueue(source, model=None, origin='api'):
    if source['kind'] != 'audio' or source['duration'] < 1:
        raise HTTPException(422, 'Transcription needs an audio recording of at least one second.')
    model = recognizer(model).name
    existing = S.one("""SELECT * FROM jobs WHERE source_id=? AND model=? AND origin=?
                        AND kind='transcription' AND status IN ('queued','running')""", (source['id'], model, origin))
    if existing:
        return existing
    if S.one("SELECT count(*) AS n FROM jobs WHERE kind='transcription' AND status IN ('queued','running')")['n'] >= 24:
        raise HTTPException(429, 'The transcription queue is full. Please try again later.')
    return S.create_job(source, kind='transcription', origin=origin, model=model)


@app.post('/api/transcriptions', status_code=202)
async def transcribe(payload: TranscribeCreate):
    return enqueue(require_artifact(payload.artifact_id), payload.model)


@app.post('/v1/transcription-jobs', status_code=202)
async def upload_transcription(file: UploadFile = File(...), session_id: str | None = Form(None),
                               model: ASRModel | None = Form(None)):
    return await transcription_upload(file, session_id, model, 'api')


@app.post('/api/studio/transcriptions', status_code=202, include_in_schema=False)
async def studio_transcription(file: UploadFile = File(...), model: ASRModel | None = Form(None)):
    worker = recognizer(model, require_ready=True)
    return await transcription_upload(file, None, worker.name, 'web')


class RecordingClockAnchor(StrictModel):
    offset: float = Field(ge=0, le=MAX_DURATION)
    at: AwareDatetime


recording_clock_adapter = TypeAdapter(list[RecordingClockAnchor])


@app.post('/api/studio/recordings', status_code=202, include_in_schema=False)
async def sync_recording(
    file: UploadFile = File(...),
    capture_id: str = Form(pattern=r'^[a-f0-9]{32}$'),
    model: ASRModel = Form(),
    notes: str = Form(default='', max_length=100000),
    notes_changed: bool = Form(default=True),
    title: str = Form(default='', max_length=120),
    title_changed: bool = Form(default=False),
    captured_at: AwareDatetime | None = Form(default=None),
    clock_anchors: str | None = Form(default=None),
    clock_timezone: str | None = Form(default=None, max_length=128),
    job_id: str | None = Form(None),
    source_id: str | None = Form(None),
):
    if bool(job_id) != bool(source_id):
        raise HTTPException(422, 'A continuation needs both the job and its current audio source.')
    receipt = S.one('SELECT job_id FROM recording_uploads WHERE id=?', (capture_id,))
    if receipt:
        return get_job(receipt['job_id'])
    try:
        anchors = [anchor.model_dump(mode='json') for anchor in recording_clock_adapter.validate_json(clock_anchors or '[]')]
    except ValidationError as error:
        raise HTTPException(422, 'Invalid recording clock timing.') from error
    if any(left['offset'] >= right['offset'] for left, right in zip(anchors, anchors[1:])):
        raise HTTPException(422, 'Recording clock offsets must be in audio order.')
    if not anchors or anchors[0]['offset'] > 0:
        anchors.insert(0, {'offset': 0, 'at': captured_at.isoformat() if captured_at else None, 'estimated': True})
    lock = job_id or capture_id
    if lock in recording_writes:
        raise HTTPException(409, 'This recording is still being saved. Try again shortly.')
    recording_writes.add(lock)
    session_id, source = None, None
    try:
        if job_id:
            job = get_job(job_id)
            if job['kind'] != 'transcription' or not job['source']['metadata'].get('live'):
                raise HTTPException(422, 'Choose a saved live recording to continue.')
            if source_id != job['source_id'] or job['status'] in ('queued', 'running'):
                raise HTTPException(409, 'The previous recording changed or is still processing.')
            session_id = job['session_id']
        else:
            job_id = S.new_id()
            session_id = S.session('Live dictation')['id']
        with using_session(session_id):
            source = await receive_audio(session_id, file)
            if source['duration'] < 1 and not source_id:
                raise HTTPException(422, 'Record at least one second before saving.')
            duration = source['duration']
            metadata = {**source['metadata'], 'live': True}
            if anchors[-1]['offset'] >= duration:
                raise HTTPException(422, 'Recording clock offsets must fall within the audio.')
            if captured_at:
                metadata['captured_at'] = captured_at.isoformat()
            metadata['clock_anchors'] = anchors
            if source_id:
                previous = require_artifact(source_id, session_id)
                duration += previous['duration']
                if duration > MAX_DURATION:
                    raise HTTPException(422, 'A recording can be up to four hours long.')
                path = artifact_path(source)
                combined = path.with_name('combined.wav')
                await asyncio.to_thread(audio.join_wav, artifact_path(previous), path, combined)
                current = S.one('SELECT source_id, status FROM jobs WHERE id=?', (job_id,))
                if not current or current['source_id'] != source_id or current['status'] in ('queued', 'running'):
                    raise HTTPException(409, 'The previous recording changed or is still processing.')
                combined.replace(path)
                (path.parent / 'original').unlink()
                metadata = {'live': True, 'continuations': [*continuation_times(previous), previous['duration']],
                            'captured_at': previous['metadata'].get('captured_at') or job['created_at']}
                metadata['clock_anchors'] = recording_clock(previous) + [
                    {**anchor, 'offset': anchor['offset'] + previous['duration']} for anchor in anchors]
                clock_timezone = previous['metadata'].get('clock_timezone') or clock_timezone
            if clock_timezone:
                metadata['clock_timezone'] = clock_timezone
            if S.one("SELECT count(*) AS n FROM jobs WHERE kind='transcription' AND status IN ('queued','running')")['n'] >= 24:
                raise HTTPException(429, 'The transcription queue is full. Try again shortly.')
            if source_id:
                checkpoint_path(job_id).unlink(missing_ok=True)
            S.save_recording(capture_id, job_id, source, metadata, duration, model, notes, source_id, notes_changed,
                             title=title.strip() if title_changed or not source_id else None)
    except BaseException:
        if session_id and not source_id:
            remove_saved_files(*S.delete_session(session_id))
        elif source:
            S.delete_artifact(source['id'])
            remove_saved_files([source['id']], [])
        raise
    finally:
        recording_writes.remove(lock)
    return get_job(job_id)


async def transcription_upload(file, session_id, model, origin):
    created = session_id is None
    if session_id:
        require_session(session_id)
    else:
        session_id = S.session(Path(file.filename or 'Transcription').stem)['id']
    try:
        return enqueue(await import_audio(session_id, file), model, origin)
    except BaseException:
        if created:
            remove_saved_files(*S.delete_session(session_id))
        raise


@app.get('/api/jobs')
def job_history(origin: Literal['all', 'web', 'api'] = 'all', before: str | None = None, archived: bool = False):
    if before:
        timestamp, sep, identity = before.partition('|')
        if not sep or not identity:
            raise HTTPException(422, 'Invalid history cursor.')
    else:
        timestamp, identity = '9999', ''
    rows = S.many("""SELECT j.*, s.title, a.label AS source_label,
                            substr(CASE WHEN j.kind='speech' THEN a.text ELSE r.text END, 1, 320) AS preview,
                            r.duration AS result_duration,
                            coalesce(json_extract(a.metadata, '$.live'), 0) AS live
                     FROM jobs j JOIN sessions s ON s.id=j.session_id
                     JOIN artifacts a ON a.id=j.source_id LEFT JOIN artifacts r ON r.id=j.result_id
                     WHERE j.archived=? AND (?='all' OR j.origin=?) AND (j.created_at, j.id)<(?,?)
                     ORDER BY j.created_at DESC, j.id DESC LIMIT 41""",
                  (archived, origin, origin, timestamp, identity))
    jobs = rows[:40]
    cursor = jobs[-1]['created_at'] + '|' + jobs[-1]['id'] if len(rows) > 40 else None
    return {'jobs': jobs, 'next': cursor}


@app.get('/v1/transcription-jobs/{identity}')
@app.get('/api/jobs/{identity}')
def get_job(identity: str):
    job = S.one('SELECT * FROM jobs WHERE id=?', (identity,))
    if not job:
        raise HTTPException(404, 'Job not found.')
    job['result'] = publish_artifact(require_artifact(job['result_id'])) if job['result_id'] else None
    source = require_artifact(job['source_id'])
    job['source'] = publish_artifact(source)
    if source['metadata'].get('live'):
        job['source']['metadata']['continuations'] = continuation_times(source)
        job['source']['metadata']['clock_anchors'] = recording_clock(source)
    notes = S.one('SELECT text FROM recording_notes WHERE job_id=?', (identity,))
    job['notes'] = notes['text'] if notes else ''
    return job


class JobArchive(StrictModel):
    archived: bool


@app.patch('/api/jobs/{identity}', include_in_schema=False)
async def archive_job(identity: str, payload: JobArchive):
    if not S.one('SELECT id FROM jobs WHERE id=?', (identity,)):
        raise HTTPException(404, 'Job not found.')
    S.update_job(identity, archived=payload.archived)
    return get_job(identity)


class JobNotes(StrictModel):
    notes: str = Field(max_length=100000)


@app.patch('/api/jobs/{identity}/notes', status_code=204, include_in_schema=False)
async def edit_job_notes(identity: str, payload: JobNotes):
    with S.db() as conn:
        job = conn.execute('SELECT kind FROM jobs WHERE id=?', (identity,)).fetchone()
        if not job:
            raise HTTPException(404, 'Job not found.')
        if job['kind'] != 'transcription':
            raise HTTPException(409, 'Notes are available on transcription jobs.')
        S.write_notes(conn, identity, payload.notes)
        conn.execute('UPDATE jobs SET updated_at=? WHERE id=?', (S.now(), identity))
    return Response(status_code=204)


class JobTitle(StrictModel):
    title: str = Field(max_length=120)


@app.patch('/api/jobs/{identity}/title', include_in_schema=False)
async def rename_recording(identity: str, payload: JobTitle):
    title, updated_at = payload.title.strip(), S.now()
    with S.db() as conn:
        job = conn.execute("""SELECT j.kind, json_extract(a.metadata, '$.live') AS live FROM jobs j
                            JOIN artifacts a ON a.id=j.source_id WHERE j.id=?""", (identity,)).fetchone()
        if not job:
            raise HTTPException(404, 'Job not found.')
        if job['kind'] != 'transcription' or not job['live']:
            raise HTTPException(409, 'Choose a live recording to rename.')
        conn.execute('UPDATE jobs SET custom_title=?, updated_at=? WHERE id=?', (title, updated_at, identity))
    return {'custom_title': title, 'updated_at': updated_at}


@app.delete('/api/jobs/{identity}', status_code=204, include_in_schema=False)
async def remove_job(identity: str):
    job = S.one('SELECT * FROM jobs WHERE id=?', (identity,))
    if not job:
        raise HTTPException(404, 'Job not found.')
    if job['status'] == 'running' or active_sessions.get(job['session_id']) or identity in recording_writes:
        raise HTTPException(409, 'Finish or cancel the work in this recording before deleting it.')
    remove_saved_files(S.delete_job(job), [identity])
    return Response(status_code=204)


@app.post('/api/jobs/{identity}/cancel')
async def cancel_job(identity: str):
    job = get_job(identity)
    if job['kind'] != 'transcription':
        raise HTTPException(409, 'Only transcription jobs can be cancelled.')
    if job['status'] in ('queued', 'running'):
        S.update_job(identity, status='cancelled')
    return get_job(identity)


@app.post('/api/jobs/{identity}/retry')
async def retry_job(identity: str):
    job = get_job(identity)
    if job['kind'] != 'transcription':
        raise HTTPException(409, 'Start a new speech job using the original text.')
    if job['status'] not in ('failed', 'cancelled'):
        raise HTTPException(409, 'Only failed or cancelled jobs can be resumed.')
    if identity in active_transcriptions or identity in recording_writes:
        raise HTTPException(409, 'The previous transcription is still stopping. Try again shortly.')
    if S.one("SELECT count(*) AS n FROM jobs WHERE kind='transcription' AND status IN ('queued','running')")['n'] >= 24:
        raise HTTPException(429, 'The transcription queue is full. Please try again later.')
    S.update_job(identity, status='queued', error=None)
    return get_job(identity)


def finish_live_recording(identity, session_id, *, recovered=False, model=None, origin='api'):
    raw = DATA / 'live' / f'{identity}.wav'
    metadata = DATA / 'live' / f'{identity}.json'
    existing = S.get_artifact(identity)
    if existing:
        job = S.one('SELECT * FROM jobs WHERE source_id=? ORDER BY created_at DESC LIMIT 1', (identity,))
        job = job or enqueue(existing, model, origin)
        metadata.unlink(missing_ok=True)
        return existing, job
    target = DATA / 'artifacts' / identity / 'audio.wav'
    path = raw if raw.exists() else target
    with wave.open(str(path)) as source:
        duration = source.getnframes() / source.getframerate()
    if duration < 1:
        raw.unlink(missing_ok=True)
        metadata.unlink(missing_ok=True)
        return None, None
    require_session(session_id)
    target.parent.mkdir(exist_ok=True)
    if raw.exists():
        raw.replace(target)
    source_metadata = {'live': True, 'recovered': recovered}
    with contextlib.suppress(OSError, ValueError):
        if started := json.loads(metadata.read_text()).get('created_at'):
            source_metadata['captured_at'] = started
    source = S.artifact(session_id, 'audio', 'Recovered live recording' if recovered else 'Live recording',
                        identity=identity, file=str(target.relative_to(DATA)), duration=duration,
                        metadata=source_metadata)
    auto_title(session_id, 'Live dictation')
    job = enqueue(source, model, origin)
    metadata.unlink(missing_ok=True)
    return source, job


@app.websocket('/v1/audio/transcriptions/live')
async def api_live_transcription(socket: WebSocket):
    await live_transcription(socket, 'api')


@app.websocket('/api/studio/transcriptions/live')
async def studio_live_transcription(socket: WebSocket):
    await live_transcription(socket, 'web')


async def live_transcription(socket: WebSocket, origin):
    if not valid_origin(socket.headers.get('origin'), socket.headers.get('host')):
        await socket.close(code=1008)
        return
    await socket.accept()
    identity, writer, preview_task = S.new_id(), None, None
    raw_path = DATA / 'live' / f'{identity}.wav'
    metadata_path = DATA / 'live' / f'{identity}.json'
    preview_path = DATA / 'live' / f'{identity}-preview.wav'
    total_samples, buffer, committed, last_preview = 0, bytearray(), [], 0
    session_id, asr, session_guard = None, None, contextlib.ExitStack()
    try:
        setup = await asyncio.wait_for(socket.receive_json(), 15)
        preview_only = origin == 'web' and setup.get('preview_only') is True
        if not preview_only:
            session_id = setup.get('session_id')
            session_guard.enter_context(using_session(session_id))
        if setup.get('sample_rate') != 16000 or setup.get('encoding') != 'pcm_s16le':
            raise ValueError('Send 16 kHz mono signed 16-bit little-endian PCM.')
        model = setup.get('model')
        if model is not None and model not in recognizers:
            raise ValueError('Choose fluid-speech-mini or fluid-speech-pro.')
        asr = recognizer(model, require_ready=True)
        if not preview_only:
            writer = wave.open(str(raw_path), 'wb')
            writer.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            metadata_path.write_text(json.dumps({'session_id': session_id, 'created_at': S.now(),
                                                 'model': asr.name, 'origin': origin}))
        await socket.send_json({'type': 'ready', 'sample_rate': 16000})

        async def preview(snapshot, start, end):
            nonlocal committed
            with wave.open(str(preview_path), 'wb') as output:
                output.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
                output.writeframes(snapshot)
            result = (await asr.call({'path': str(preview_path)}))['result']
            tokens = [{'text': item['token'], 'start': item['startTime'] + start,
                       'end': item['endTime'] + start} for item in result.get('tokenTimings') or []]
            if tokens:
                boundary = committed[-1]['end'] if committed else 0
                fresh = [item for item in tokens if (item['start'] + item['end']) / 2 >= boundary]
                stable = [item for item in fresh if item['end'] < end - 3]
                committed.extend(stable)
                display = committed + [item for item in fresh if item not in stable]
                text = ''.join(item['text'] for item in display).replace('▁', ' ').strip()
            else:
                text = result['text']
            await socket.send_json({'type': 'partial', 'text': text, 'seconds': round(end, 1), 'provisional': True})

        while True:
            message = await asyncio.wait_for(socket.receive(), 120)
            if message['type'] == 'websocket.disconnect':
                break
            if message.get('text'):
                control = json.loads(message['text'])
                if control.get('type') == 'stop':
                    break
                continue
            data = message.get('bytes', b'')
            if len(data) > 128000 or len(data) % 2:
                raise ValueError('PCM frames must have an even length and be at most 128 KB.')
            if total_samples / 16000 > MAX_DURATION:
                raise ValueError('Live sessions may be up to four hours long.')
            if writer:
                writer.writeframes(data)
            total_samples += len(data) // 2
            buffer.extend(data)
            if len(buffer) > 20 * 32000:
                del buffer[:len(buffer) - 20 * 32000]
            seconds = total_samples / 16000
            if seconds - last_preview >= 2.5 and (not preview_task or preview_task.done()):
                if preview_task:
                    await preview_task
                last_preview = seconds
                preview_task = asyncio.create_task(preview(bytes(buffer), seconds - len(buffer) / 32000, seconds))
        if preview_task:
            with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                await preview_task
        if preview_only:
            return
        writer.close()
        writer = None
        if total_samples >= 16000:
            source, job = finish_live_recording(identity, session_id, model=asr.name, origin=origin)
            with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                await socket.send_json({'type': 'saved', 'artifact': publish_artifact(source), 'job': job,
                                        'message': 'Recording saved. Final transcription is running.'})
        else:
            with contextlib.suppress(WebSocketDisconnect, RuntimeError):
                await socket.send_json({'type': 'error', 'message': 'Record at least one second of speech.'})
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except Exception as error:
        with contextlib.suppress(WebSocketDisconnect, RuntimeError):
            await socket.send_json({'type': 'error', 'message': error.detail if isinstance(error, HTTPException) else str(error)})
    finally:
        if preview_task and not preview_task.done():
            preview_task.cancel()
            await asyncio.gather(preview_task, return_exceptions=True)
        if writer:
            writer.close()
        if metadata_path.exists():
            with contextlib.suppress(Exception):
                finish_live_recording(identity, session_id, recovered=True, model=asr.name, origin=origin)
        preview_path.unlink(missing_ok=True)
        session_guard.close()
        with contextlib.suppress(RuntimeError):
            await socket.close()


app.mount('/static', StaticFiles(directory=ROOT / 'static'), name='static')


@app.get('/service-worker.js', include_in_schema=False)
def service_worker():
    return FileResponse(ROOT / 'static/service-worker.js', media_type='text/javascript')


@app.get('/', include_in_schema=False)
def index():
    return FileResponse(ROOT / 'static/index.html')
