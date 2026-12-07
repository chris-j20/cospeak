const floor = -60;
const windows = 50;

// One PCM frame represents 100 ms at 16 kHz. Convert its RMS to decibels relative to full scale.
export function micLevel(frame) {
  const samples = new Int16Array(frame);
  let sum = 0;
  for (const sample of samples) sum += (sample / 32768) ** 2;
  return Math.max(floor, Math.min(0, 10 * Math.log10(sum / (samples.length || 1))));
}

export function createMicMonitor(canvas, readout, preview) {
  const levels = Array(windows + 1).fill(floor);
  const surfaces = [canvas, preview].filter(Boolean).map((canvas) => ({canvas, context: canvas.getContext('2d')}));

  function draw() {
    for (const {canvas, context} of surfaces) {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height || !context) continue;
      const scale = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * scale);
      const pixelHeight = Math.round(height * scale);
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      context.strokeStyle = getComputedStyle(canvas).color;
      context.lineWidth = 2;
      context.lineJoin = 'round';
      context.beginPath();
      levels.forEach((level, index) => {
        const x = index * width / windows;
        const y = 3 + level / floor * (height - 6);
        if (index) context.lineTo(x, y);
        else context.moveTo(x, y);
      });
      context.stroke();
    }
  }

  return {
    draw,
    reset() {
      levels.fill(floor);
      readout.textContent = '— dBFS';
      draw();
    },
    push(frame) {
      const level = micLevel(frame);
      levels.push(level);
      levels.shift();
      readout.textContent = level === floor ? '≤ −60 dBFS' : `${Math.round(level)} dBFS`;
      draw();
    }
  };
}
