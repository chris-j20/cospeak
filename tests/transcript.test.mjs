import assert from 'node:assert/strict';
import test from 'node:test';
import {activeSegmentIndex, formatTimestamp, readingText, recordingClock, timestampEntries, transcriptParts} from '../static/transcript.mjs';

test('timestamps show elapsed time with hours only when needed', () => {
  for (const [seconds, label] of [[0, '0:00'], [2.8, '0:02'], [59.9, '0:59'],
    [60, '1:00'], [3599.9, '59:59'], [3600, '1:00:00'], [3743.2, '1:02:23']]) {
    assert.equal(formatTimestamp(seconds), label);
  }
});

test('time of day uses the recording zone and jumps at a resume', () => {
  const clock = recordingClock({clock_timezone: 'Pacific/Auckland', clock_anchors: [
    {offset: 0, at: '2026-12-07T19:32:34Z'},
    {offset: 12.5, at: '2026-12-08T01:48:05Z'}
  ]});
  assert.equal(clock.format(0), '08:32:34');
  assert.equal(clock.format(7.8), '08:32:41');
  assert.equal(clock.format(12.5), '14:48:05');
  assert.equal(clock.format(14), '14:48:06');
});

test('older time of day labels use elapsed time for unknown gaps', () => {
  const clock = recordingClock({clock_timezone: 'UTC', clock_anchors: [
    {offset: 0, at: '2026-12-07T23:59:59Z', estimated: true},
    {offset: 8, at: null}
  ]});
  assert.equal(clock.format(2), '≈ 00:00:01');
  assert.equal(clock.format(8), '0:08');
  assert.equal(clock.estimated, true);
  assert.equal(clock.incomplete, true);
  assert.equal(recordingClock({clock_anchors: [{offset: 0, at: null}]}), undefined);
});

test('playback highlights only the current segment, including boundaries and silence',()=>{
  const segments=[{start:1,end:3},{start:3,end:4.5},{start:6,end:9}];
  for(const [time,index] of [[0,-1],[1,0],[2.999,0],[3,1],[4.5,-1],[5,-1],[6,2],[9,-1]]){
    assert.equal(activeSegmentIndex(segments,time),index);
  }
  assert.equal(activeSegmentIndex([],2),-1);
  assert.equal(activeSegmentIndex(segments,NaN),-1);
});

test('seeking backwards, to the end, and across overlapping segments is independent of previous playback',()=>{
  const segments=[{start:0,end:4},{start:3,end:7},{start:8,end:10}];
  assert.equal(activeSegmentIndex(segments,8.5),2);
  assert.equal(activeSegmentIndex(segments,1),0);
  assert.equal(activeSegmentIndex(segments,3.5),1);
  assert.equal(activeSegmentIndex(segments,10),-1);
});

const phrase='Keep these exact words, punctuation, and spacing as they were spoken.';
const segment=(text,start,end)=>({text,start,end});

test('continuation markers preserve transcript wording and timestamp indexes', () => {
  const segments = [segment('Earlier words.', 0, 2.1), segment('New words.', 2.3, 4)];
  assert.deepEqual(transcriptParts('Earlier words. New words.', segments, [2.2]), [
    {text: 'Earlier words.'}, {time: 2.2}, {text: 'New words.'}
  ]);
  assert.deepEqual(timestampEntries(segments, [2.2]), [
    {segment: segments[0], index: 0}, {time: 2.2}, {segment: segments[1], index: 1}
  ]);
});

test('reading view adds paragraphs at pauses without changing words',()=>{
  const first=Array(4).fill(phrase).join(' '),second='And now we start another thought.';
  const text=first+' '+second;
  assert.equal(readingText(text,[segment(first,0,12),segment(second,14,19)]),first+'\n\n'+second);
  assert.equal(text.includes('\n'),false);
});

test('long uninterrupted speech gets readable paragraphs with exact word order and punctuation',()=>{
  const parts=Array.from({length:24},(_,i)=>`${i}: ${phrase}`);
  const text=parts.join(' '),segments=parts.map((part,i)=>segment(part,i*4,i*4+4));
  const result=readingText(text,segments);
  assert.ok(result.split('\n\n').length>=3);
  assert.equal(result.replace(/\s+/g,' '),text);
});

test('existing line breaks and text without timing are preserved exactly',()=>{
  const text='First line.\nSecond line.\n\nA paragraph.\r\nLast line.';
  assert.equal(readingText(text,[segment('First line.',0,1)]),text);
  assert.equal(readingText(phrase),phrase);
  assert.equal(readingText(''), '');
});

test('reading formatting falls back to the saved text if timing text differs',()=>{
  const text=Array(12).fill(phrase).join(' ');
  assert.equal(readingText(text,[segment('Different text.',0,5)]),text);
});
