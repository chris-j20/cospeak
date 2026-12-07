const weekday = new Intl.DateTimeFormat(undefined, {weekday: 'long'});
const fullDate = new Intl.DateTimeFormat(undefined, {weekday: 'long', day: 'numeric', month: 'short', year: 'numeric'});

export function recordingDuration(seconds) {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const hours = Math.floor(minutes / 60);
  if (hours) return minutes % 60 ? `${hours} hr ${minutes % 60} min` : `${hours} hr`;
  if (minutes) return whole % 60 ? `${minutes} min ${whole % 60} sec` : `${minutes} min`;
  return `${whole} sec`;
}

export function jobDay(value, now = new Date()) {
  const date = new Date(value);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - (today.getDay() + 6) % 7);
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  const label = day.getTime() === today.getTime() ? 'Today' :
    day.getTime() === yesterday.getTime() ? 'Yesterday' :
    day >= weekStart && day < today ? weekday.format(day) : fullDate.format(day);
  return {key: day.getTime(), label};
}

export function audioLabel(label) {
  return !label || /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\.[a-z0-9]+)?$/i.test(label) ?
    'Audio recording' : label;
}
