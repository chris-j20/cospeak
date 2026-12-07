const rate = 16000;
let database;

function recordingDB() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('cospeak-recordings', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts', {keyPath: 'id'});
      request.result.createObjectStore('audio');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(stores, mode, operation) {
  const db = await recordingDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const result = operation(tx);
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error ?? new Error('Recording storage was interrupted.'));
  });
}

export function listDrafts() {
  return transaction(['drafts'], 'readonly', (tx) => tx.objectStore('drafts').getAll());
}

export function saveDraft(draft, part) {
  return transaction(['drafts', 'audio'], 'readwrite', (tx) => {
    if (part) tx.objectStore('audio').put(part, [draft.id, draft.parts]);
    tx.objectStore('drafts').put(draft);
  });
}

function audioParts(id) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

export function removeDraft(id) {
  return transaction(['drafts', 'audio'], 'readwrite', (tx) => {
    tx.objectStore('audio').delete(audioParts(id));
    tx.objectStore('drafts').delete(id);
  });
}

export function wavFile(parts, samples) {
  const header = new ArrayBuffer(44);
  const fields = new DataView(header);
  const text = (offset, string) => {
    for (const [index, char] of [...string].entries()) fields.setUint8(offset + index, char.charCodeAt(0));
  };
  text(0, 'RIFF');
  fields.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVEfmt ');
  fields.setUint32(16, 16, true);
  fields.setUint16(20, 1, true);
  fields.setUint16(22, 1, true);
  fields.setUint32(24, rate, true);
  fields.setUint32(28, rate * 2, true);
  fields.setUint16(32, 2, true);
  fields.setUint16(34, 16, true);
  text(36, 'data');
  fields.setUint32(40, samples * 2, true);
  return new File([header, ...parts], 'Live dictation.wav', {type: 'audio/wav'});
}

export async function draftAudio(draft) {
  const parts = await transaction(['audio'], 'readonly', (tx) => tx.objectStore('audio').getAll(audioParts(draft.id)));
  return wavFile(parts, draft.samples);
}
