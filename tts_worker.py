"""One persistent Raven handle; stdout is reserved for the NDJSON protocol."""
import array
import ctypes as C
import json
import os
import sys
import time
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent
channel = os.fdopen(os.dup(1), 'w', buffering=1)
os.dup2(2, 1)


def emit(value):
    channel.write(json.dumps(value) + '\n')


try:
    lib = C.CDLL(str(ROOT / 'vendor/pocket-tts-raven/libpocket_tts.dylib'))
    lib.ptt_create_ex.argtypes = [C.c_char_p, C.c_char_p, C.c_char_p, C.c_char_p, C.c_float, C.c_int, C.c_int, C.c_int]
    lib.ptt_create_ex.restype = C.c_void_p
    lib.ptt_stream_start.argtypes = [C.c_void_p, C.c_char_p, C.c_char_p]
    lib.ptt_stream_start.restype = C.c_void_p
    lib.ptt_stream_read.argtypes = [C.c_void_p, C.POINTER(C.POINTER(C.c_float)), C.POINTER(C.c_int)]
    lib.ptt_stream_read.restype = C.c_int
    lib.ptt_stream_end.argtypes = [C.c_void_p]
    lib.ptt_free_audio.argtypes = [C.POINTER(C.c_float)]
    lib.ptt_destroy.argtypes = [C.c_void_p]
    lib.ptt_warmup.argtypes = [C.c_void_p]
    lib.ptt_warmup.restype = C.c_double
    models = ROOT / 'vendor/pocket-tts-raven/models'
    handle = lib.ptt_create_ex(str(models).encode(), sys.argv[1].encode(),
                             str(models / 'tokenizer.model').encode(), b'int8', 0.7, 1, 4, 0)
    if not handle:
        raise RuntimeError('Raven could not load its prepared models')
    lib.ptt_warmup(handle)
    emit({'ready': True})
    for line in sys.stdin:
        stream = None
        destination = None
        try:
            request = json.loads(line)
            destination = Path(request['output'])
            started, sample_count = time.monotonic(), 0
            stream = lib.ptt_stream_start(handle, request['text'].encode(), request['voice'].encode())
            if not stream:
                raise RuntimeError('Raven could not start this voice')
            with wave.open(str(destination), 'wb') as output:
                output.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
                while True:
                    pointer, length = C.POINTER(C.c_float)(), C.c_int()
                    result = lib.ptt_stream_read(stream, C.byref(pointer), C.byref(length))
                    if result == 0:
                        break
                    if result < 0:
                        raise RuntimeError('Speech generation failed')
                    try:
                        pcm = array.array('h', (round(max(-1.0, min(1.0, pointer[i])) * 32767)
                                                for i in range(length.value)))
                        if sys.byteorder != 'little':
                            pcm.byteswap()
                        output.writeframes(pcm.tobytes())
                        sample_count += length.value
                    finally:
                        lib.ptt_free_audio(pointer)
            if sample_count < 240:
                raise RuntimeError('Raven returned empty audio; try a longer phrase or another sample')
            emit({'duration': sample_count / 24000, 'elapsed': time.monotonic() - started})
        except Exception as error:
            if destination:
                destination.unlink(missing_ok=True)
            emit({'error': str(error)})
        finally:
            if stream:
                lib.ptt_stream_end(stream)
    lib.ptt_destroy(handle)
except Exception as error:
    emit({'ready': False, 'error': str(error)})
    sys.exit(1)
