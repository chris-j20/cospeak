#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
model="${1:-}"
case "$model" in
  raven|fluid-speech-mini|fluid-speech-pro) ;;
  *) echo "Choose raven, fluid-speech-mini or fluid-speech-pro." >&2; exit 2 ;;
esac
export PATH="$root/.venv/bin:$PATH"
export UV_CACHE_DIR="$root/.cache/uv" UV_PYTHON="$root/.venv/bin/python"
export HF_HOME="$root/.cache/huggingface"

pin() {
  python -c 'import json,sys; print(json.load(open("engines.lock.json"))[sys.argv[1]][sys.argv[2]])' "$1" "$2"
}

checkout() {
  local key="$1" destination="$2" revision
  revision="$(pin "$key" commit)"
  if [ ! -d "$destination/.git" ]; then
    mkdir -p "$destination"
    git -C "$destination" init -q
    git -C "$destination" remote add origin "$(pin "$key" repository)"
  fi
  if ! git -C "$destination" cat-file -e "$revision^{commit}" 2>/dev/null; then
    git -C "$destination" fetch --depth 1 origin "$revision"
  fi
  git -C "$destination" checkout --detach "$revision"
}

if [ "$model" = raven ]; then
  checkout raven vendor/pocket-tts-raven
  checkout dr_libs vendor/dr_libs
  # Raven pins this exact Microsoft archive. Use a byte-verified mirror if GitHub is unavailable.
  ort_archive="onnxruntime-osx-universal2-1.23.2.tgz"
  ort_sha="49ae8e3a66ccb18d98ad3fe7f5906b6d7887df8a5edd40f49eb2b14e20885809"
  mkdir -p .cache/onnxruntime
  ort_path=".cache/onnxruntime/$ort_archive"
  ort_verified() { printf '%s  %s\n' "$ort_sha" "$1" | shasum -a 256 -c -; }
  if [ ! -f "$ort_path" ] || ! ort_verified "$ort_path"; then
    if ! curl -fsSL --retry 2 "https://github.com/microsoft/onnxruntime/releases/download/v1.23.2/$ort_archive" -o "$ort_path.part" ||
       ! ort_verified "$ort_path.part"; then
      curl -fsSL --retry 2 "https://huggingface.co/csukuangfj/onnxruntime-libs/resolve/82dd633f912b8dfe8a6544a369baac5bfbd88c1e/1.23.2/$ort_archive" -o "$ort_path.part"
      ort_verified "$ort_path.part"
    fi
    mv "$ort_path.part" "$ort_path"
  fi
  tar -xzf "$ort_path" -C .cache/onnxruntime
  cmake -S vendor/pocket-tts-raven -B vendor/pocket-tts-raven/.build \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIB=ON -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
    -DFETCHCONTENT_SOURCE_DIR_DR_LIBS="$root/vendor/dr_libs" \
    -DFETCHCONTENT_SOURCE_DIR_ONNXRUNTIME="$root/.cache/onnxruntime/${ort_archive%.tgz}"
  cmake --build vendor/pocket-tts-raven/.build --parallel 5
  (cd vendor/pocket-tts-raven && bash tools/prepare_models.sh)
else
  key="${model//-/_}"
  if [ ! -x native/.build/release/SpeechWorker ]; then
    checkout fluid_audio vendor/FluidAudio
    swift build --package-path native -c release --jobs 5
  fi
  python - "$(pin "$key" repository)" "$(pin "$key" revision)" "models/$model" <<'PY'
from pathlib import Path
import sys
from huggingface_hub import snapshot_download

repo, revision, directory = sys.argv[1:]
snapshot_download(repo, revision=revision, local_dir=directory,
                  allow_patterns=['*.mlmodelc/*', '*vocab*.json', 'LICENSE', 'NOTICE', 'config.json'],
                  token=False)
for name in ('Preprocessor', 'Encoder', 'Decoder', 'JointDecision'):
    if not (Path(directory) / f'{name}.mlmodelc' / 'coremldata.bin').is_file():
        raise SystemExit(f'Missing the downloaded {name} model.')
PY
fi
mkdir -p models
touch "models/.$model-installed"
