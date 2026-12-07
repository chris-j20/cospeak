import asyncio
import json
import math
import shutil
import wave
from pathlib import Path

FFMPEG = shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg'
FFPROBE = shutil.which('ffprobe') or '/opt/homebrew/bin/ffprobe'
FORMATS = 'wav,w64,mp3,aac,mov,matroska,webm,ogg,flac,aiff,caf,mpeg,mpegts,amr'


async def command(*args, timeout=300):
    process = await asyncio.create_subprocess_exec(*map(str, args), stdout=asyncio.subprocess.PIPE,
                                                  stderr=asyncio.subprocess.PIPE)
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout)
    except BaseException:
        if process.returncode is None:
            process.kill()
        await process.wait()
        raise
    if process.returncode:
        raise ValueError('Audio could not be decoded. Try WAV, MP3, M4A, FLAC, OGG, or WebM.')
    return stdout


async def probe(path):
    raw = await command(FFPROBE, '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', FORMATS, '-show_entries',
                        'format=duration:stream=codec_type', '-of', 'json', path, timeout=30)
    info = json.loads(raw)
    duration = float(info.get('format', {}).get('duration', 0))
    if not any(stream.get('codec_type') == 'audio' for stream in info.get('streams', [])):
        raise ValueError('This file has no audio track.')
    if not math.isfinite(duration) or duration <= 0:
        # Browser WebM recordings can omit duration; normalize before measuring.
        return None
    return duration


async def normalize(source, destination, *, start=0, duration=None, rate=16000):
    args = [FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
            '-protocol_whitelist', 'file,pipe', '-format_whitelist', FORMATS, '-i', str(source)]
    if start:
        args += ['-ss', str(start)]
    if duration is not None:
        args += ['-t', str(duration)]
    args += ['-map', '0:a:0', '-vn', '-ac', '1', '-ar', str(rate), '-c:a', 'pcm_s16le', str(destination)]
    await command(*args)
    with wave.open(str(destination)) as audio:
        seconds = audio.getnframes() / audio.getframerate()
    return seconds


def slice_wav(source, destination, start, end):
    with wave.open(str(source)) as audio:
        audio.setpos(round(start * audio.getframerate()))
        frames = audio.readframes(round((end - start) * audio.getframerate()))
        params = audio.getparams()
    with wave.open(str(destination), 'wb') as out:
        out.setparams(params)
        out.writeframes(frames)


def join_wav(first, second, output):
    with wave.open(str(output), 'wb') as destination:
        destination.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
        for path in (first, second):
            with wave.open(str(path)) as source:
                if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 16000):
                    raise ValueError('The original recording is incompatible with continuation.')
                while frames := source.readframes(65536):
                    destination.writeframesraw(frames)


def tokens_to_segments(tokens, continuations=()):
    """SentencePiece tokens become readable subtitles without invented word spacing."""
    segments, current = [], None
    boundaries = iter(continuations)
    boundary = next(boundaries, math.inf)
    for token in tokens:
        text = token['text'].replace('▁', ' ')
        if not text:
            continue
        continued = False
        if current is None or text.startswith(' '):
            while token['start'] >= boundary:
                continued = True
                boundary = next(boundaries, math.inf)
        should_split = current and text.startswith(' ') and (
            continued or token['start'] - current['end'] > 0.7 or len(current['text']) >= 76
            or token['end'] - current['start'] > 7 or current['text'].rstrip().endswith(('.', '?', '!')))
        if should_split:
            current['text'] = current['text'].strip()
            if current['text']:
                segments.append(current)
            current = None
        if current is None:
            current = {'start': token['start'], 'end': token['end'], 'text': text}
        else:
            current['text'] += text
            current['end'] = max(current['end'], token['end'])
    if current and current['text'].strip():
        current['text'] = current['text'].strip()
        segments.append(current)
    return segments


def subtitle_time(value, separator):
    milliseconds = max(0, round(value * 1000))
    hours, milliseconds = divmod(milliseconds, 3600000)
    minutes, milliseconds = divmod(milliseconds, 60000)
    seconds, milliseconds = divmod(milliseconds, 1000)
    return f'{hours:02}:{minutes:02}:{seconds:02}{separator}{milliseconds:03}'


def subtitles(segments, format):
    output = ['WEBVTT\n'] if format == 'vtt' else []
    separator = '.' if format == 'vtt' else ','
    for i, item in enumerate(segments, 1):
        text = item['text'].replace('-->', '→')
        output.append(f'{i}\n{subtitle_time(item["start"], separator)} --> '
                      f'{subtitle_time(item["end"], separator)}\n{text}\n')
    return '\n'.join(output)
