export function formatTimestamp(seconds) {
  const elapsed = Math.floor(seconds);
  const hours = Math.floor(elapsed / 3600);
  const minutes = Math.floor(elapsed / 60) % 60;
  const remainder = String(elapsed % 60).padStart(2, '0');
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}`
    : `${minutes}:${remainder}`;
}

export function recordingClock(metadata = {}) {
  const anchors = (metadata.clock_anchors ?? []).map((anchor) => ({...anchor, time: Date.parse(anchor.at)}));
  if (!anchors.some((anchor) => Number.isFinite(anchor.time))) return;
  const options = {hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'};
  let clock;
  try {
    clock = new Intl.DateTimeFormat('en-US', {...options, timeZone: metadata.clock_timezone});
  } catch {
    clock = new Intl.DateTimeFormat('en-US', options);
  }
  return {
    estimated: anchors.some((anchor) => anchor.estimated && Number.isFinite(anchor.time)),
    incomplete: anchors[0].offset > 0 || anchors.some((anchor) => !Number.isFinite(anchor.time)),
    format(seconds) {
      const anchor = anchors.findLast((point) => point.offset <= seconds);
      if (!Number.isFinite(anchor?.time)) return formatTimestamp(seconds);
      const time = anchor.time + (seconds - anchor.offset) * 1000;
      return (anchor.estimated ? '≈ ' : '') + clock.format(time);
    }
  };
}

export function timestampEntries(segments, continuations) {
  const entries = [];
  let boundary = 0;
  segments.forEach((segment, index) => {
    while (boundary < continuations.length && continuations[boundary] <= segment.start) {
      entries.push({time: continuations[boundary++]});
    }
    entries.push({segment, index});
  });
  while (boundary < continuations.length) entries.push({time: continuations[boundary++]});
  return entries;
}

export function transcriptParts(text, segments, continuations) {
  if (!continuations.length) return [{text: readingText(text, segments)}];
  const offsets = [];
  let cursor = 0;
  for (const segment of segments) {
    const start = text.indexOf(segment.text, cursor);
    if (start < 0) return [{text}, ...continuations.map((time) => ({time}))];
    offsets.push(start);
    cursor = start + segment.text.length;
  }

  const parts = [];
  let firstSegment = 0;
  let firstCharacter = 0;
  for (const time of continuations) {
    const index = segments.findIndex((segment, index) => index >= firstSegment && segment.start >= time);
    const nextSegment = index < 0 ? segments.length : index;
    const nextCharacter = offsets[nextSegment] ?? text.length;
    const passage = text.slice(firstCharacter, nextCharacter).trim();
    if (passage) parts.push({text: readingText(passage, segments.slice(firstSegment, nextSegment))});
    parts.push({time});
    firstSegment = nextSegment;
    firstCharacter = nextCharacter;
  }
  const remaining = text.slice(firstCharacter).trim();
  if (remaining) parts.push({text: readingText(remaining, segments.slice(firstSegment))});
  return parts;
}

export function activeSegmentIndex(segments, seconds) {
  if (!Number.isFinite(seconds)) return -1;
  let left = 0, right = segments.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (segments[middle].start <= seconds) left = middle + 1;
    else right = middle;
  }
  const index = left - 1;
  return index >= 0 && seconds < segments[index].end ? index : -1;
}

export function readingText(text, segments = []) {
  if (!text || /[\r\n]/.test(text) || !segments.length) return text;
  const paragraphs = [];
  let paragraphStart = 0, cursor = 0, previous;
  for (const segment of segments) {
    // Slice the saved text rather than reconstructing words from subtitles.
    const start = text.indexOf(segment.text, cursor);
    if (start < 0) return text;
    const length = start - paragraphStart;
    if (previous && ((length >= 160 && segment.start - previous.end >= 1.2)
        || (length >= 400 && /[.!?]["'”’)]?$/.test(previous.text)) || length >= 650)) {
      paragraphs.push(text.slice(paragraphStart, start).trim());
      paragraphStart = start;
    }
    cursor = start + segment.text.length;
    previous = segment;
  }
  paragraphs.push(text.slice(paragraphStart).trim());
  return paragraphs.join('\n\n');
}
