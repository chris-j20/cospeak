import assert from 'node:assert/strict';
import test from 'node:test';
import { audioLabel, jobDay, recordingDuration } from '../static/job-history.mjs';
import { micLevel } from '../static/mic-monitor.mjs';
import { wavFile } from '../static/recordings.mjs';

test('microphone level represents silence and changing RMS amplitude', () => {
  assert.equal(micLevel(new Int16Array(1600).buffer), -60);
  assert.equal(micLevel(Int16Array.of(-32768).buffer), 0);
  assert.ok(Math.abs(micLevel(Int16Array.of(-16384, 16384).buffer) + 6.0206) < .001);
});

test('an offline thirty-minute WAV contains all recorded samples', async () => {
  const second = new Blob([new Uint8Array(32000)]);
  const samples = 30 * 60 * 16000;
  const file = wavFile(Array(30 * 60).fill(second), samples);
  const header = new DataView(await file.slice(0, 44).arrayBuffer());
  assert.equal(file.size, 44 + 2 * samples);
  assert.equal(header.getUint32(24, true), 16000);
  assert.equal(header.getUint32(40, true), 2 * samples);
});

test('job sections use the local calendar and hide generated file names', () => {
  const now = new Date(2026, 11, 10, 9);
  assert.equal(jobDay(new Date(2026, 11, 10, 1).toISOString(), now).label, 'Today');
  assert.equal(jobDay(new Date(2026, 11, 9, 23).toISOString(), now).label, 'Yesterday');
  assert.equal(jobDay(new Date(2026, 11, 7, 10).toISOString(), now).label, 'Monday');
  assert.match(jobDay(new Date(2026, 11, 6, 10).toISOString(), now).label, /Sunday.*2026/);
  assert.equal(audioLabel('9fd989584ec54496b887a60112201dca.wav'), 'Audio recording');
  assert.equal(audioLabel('Notes.m4a'), 'Notes.m4a');
});

test('recording rows format durations with abbreviated units', () => {
  assert.equal(recordingDuration(0), '0 sec');
  assert.equal(recordingDuration(58.9), '58 sec');
  assert.equal(recordingDuration(60), '1 min');
  assert.equal(recordingDuration(122), '2 min 2 sec');
  assert.equal(recordingDuration(3600), '1 hr');
  assert.equal(recordingDuration(3670), '1 hr 1 min');
});
