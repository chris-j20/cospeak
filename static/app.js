import { activeSegmentIndex, formatTimestamp, recordingClock, timestampEntries, transcriptParts } from './transcript.mjs';
import { createMicMonitor } from './mic-monitor.mjs';
import { audioLabel, jobDay, recordingDuration } from './job-history.mjs';
import { draftAudio, listDrafts, removeDraft, saveDraft } from './recordings.mjs';
import { applyTint, readTint, saveTint, tintContrast, tintPresets } from './primary-tint.mjs';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));
const paths = {
  settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .2.2 1 1.7-2 2-1.7-1-.2-.1a8 8 0 0 1-2.2.9l-.5 2.3h-2.8l-.5-2.3a7 7 0 0 1-2.2-.9l-.3.1-1.6 1-2-2 1-1.7a7 7 0 0 1-.9-2.2L2.5 12.5V9.7l2.2-.5a7 7 0 0 1 .9-2.2l-1-1.7 2-2 1.7 1a7 7 0 0 1 2.2-.9l.5-2.2h2.8l.5 2.2a7 7 0 0 1 2.2.9l1.7-1 2 2-1 1.7a7 7 0 0 1 .9 2.2l2.3.5v2.8l-2.3.5a7 7 0 0 1-.7 2z" transform="translate(.5 1) scale(.92)"/>',
  sound: '<path d="M3 9v6h4l5 4V5L7 9H3m13-1a5 5 0 0 1 0 8m3-11a9 9 0 0 1 0 14"/>',
  file: '<path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10Zm0 0v7h7M8 14h8m-8 3h5"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-3 0h6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  back: '<path d="M19 12H5m7-7-7 7 7 7"/>',
  edit: '<path d="m16 4 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20z"/>',
  filter: '<path d="M4 7h16M7 12h10m-7 5h4"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  notes: '<path d="M8 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm0 0v18m3-13h6m-6 4h6m-6 4h4"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  upload: '<path d="M12 15V3m-4 4 4-4 4 4M4 16v4h16v-4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  tint: '<path d="m12 3 5.2 6.4a6.6 6.6 0 1 1-10.4 0L12 3Z"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>'
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true" class="${name}">${paths[name]}</svg>`;
const raven = 'raven';
const mini = 'fluid-speech-mini';
const pro = 'fluid-speech-pro';
const defaultRecordingTitle = 'Live dictation';
const catalog = {
  [raven]: ['Pocket TTS Raven', 'English text to speech and custom voices', 'sound'],
  [mini]: ['Fluid Speech Mini', 'English transcription · 253 MB', 'file'],
  [pro]: ['Fluid Speech Pro', 'Transcription in 25 languages · 652 MB', 'file']
};
const read = (key, fallback) => {
  try { return localStorage.getItem(`cospeak:${key}`) ?? fallback; } catch { return fallback; }
};
const save = (key, value) => {
  try { localStorage.setItem(`cospeak:${key}`, value); } catch {}
};

const workspaceGrid = $('#workspace-grid');
const hideSidebar = $('#hide-sidebar');
const showSidebar = $('#show-sidebar');
function setSidebarCollapsed(collapsed) {
  workspaceGrid.toggleAttribute('data-sidebar-collapsed', collapsed);
  hideSidebar.setAttribute('aria-expanded', !collapsed);
  showSidebar.setAttribute('aria-expanded', !collapsed);
}
setSidebarCollapsed(read('sidebar-collapsed') === 'true');
for (const button of [hideSidebar, showSidebar]) {
  button.innerHTML = icon('sidebar');
  button.addEventListener('click', () => {
    const collapsed = button === hideSidebar;
    setSidebarCollapsed(collapsed);
    save('sidebar-collapsed', collapsed);
    (collapsed ? showSidebar : hideSidebar).focus({preventScroll: true});
  });
}

const notesToggles = $$('.notes-pane-toggle');
function setNotesCollapsed(collapsed) {
  document.documentElement.toggleAttribute('data-notes-collapsed', collapsed);
  for (const button of notesToggles) {
    const label = collapsed ? 'Show Notes' : 'Hide Notes';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-expanded', !collapsed);
  }
}
setNotesCollapsed(read('notes-collapsed') === 'true');
for (const button of notesToggles) {
  button.insertAdjacentHTML('afterbegin', icon('notes'));
  button.addEventListener('click', () => {
    const collapsed = !document.documentElement.hasAttribute('data-notes-collapsed');
    setNotesCollapsed(collapsed);
    save('notes-collapsed', collapsed);
  });
}

for (const divider of $$('[data-pane-resize]')) {
  const pane = document.getElementById(divider.getAttribute('aria-controls'));
  const key = divider.dataset.paneResize + '-width';
  const direction = divider.dataset.paneResize === 'sidebar' ? 1 : -1;
  const setWidth = (width) => document.documentElement.style.setProperty('--' + key, Math.max(0, width) + 'px');
  const savedWidth = Number(read(key, ''));
  if (Number.isFinite(savedWidth) && savedWidth > 0) setWidth(savedWidth);
  const saveWidth = () => {
    const width = pane.offsetWidth;
    if (width) {
      setWidth(width);
      save(key, width);
    }
  };
  new ResizeObserver(() => {
    const width = pane.offsetWidth;
    if (!divider.clientWidth || !width) return;
    divider.setAttribute('aria-valuenow', Math.round(width * 100 / pane.parentElement.clientWidth));
    divider.setAttribute('aria-valuetext', width + ' pixels');
  }).observe(pane);

  let drag;
  divider.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    divider.focus({preventScroll: true});
    drag = {id: event.pointerId, x: event.clientX, width: pane.offsetWidth};
    divider.setPointerCapture(event.pointerId);
    divider.setAttribute('data-resizing', '');
  });
  divider.addEventListener('pointermove', (event) => {
    if (drag?.id === event.pointerId) setWidth(drag.width + (event.clientX - drag.x) * direction);
  });
  divider.addEventListener('lostpointercapture', (event) => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    divider.removeAttribute('data-resizing');
    saveWidth();
  });
  divider.addEventListener('keydown', (event) => {
    const widths = {ArrowLeft: pane.offsetWidth - 24 * direction, ArrowRight: pane.offsetWidth + 24 * direction,
      Home: 0, End: pane.parentElement.clientWidth};
    if (!Object.hasOwn(widths, event.key)) return;
    event.preventDefault();
    setWidth(widths[event.key]);
    saveWidth();
  });
}

const scheme = $('#scheme');
scheme.value = ['light', 'dark'].includes(read('scheme')) ? read('scheme') : 'system';
function applyScheme() {
  document.documentElement.dataset.scheme = scheme.value;
  save('scheme', scheme.value);
  window.webkit?.messageHandlers?.cospeakAppearance?.postMessage(scheme.value);
}
scheme.addEventListener('change', applyScheme);
applyScheme();

let tint = readTint();
const tintControls = $('#tints');
tintControls.innerHTML = tintPresets.map(([name, color]) =>
  `<button class="tint-swatch" type="button" data-tint="${color}" aria-label="${name} tint" title="${name}"
    style="--swatch:${color};--swatch-ink:${tintContrast(color).foreground}">${icon('check')}</button>`
).join('') + `<label class="tint-swatch" id="custom-tint-label" title="Custom tint">
  <span id="custom-tint-icon"></span><input type="color" id="custom-tint" aria-label="Custom primary tint"></label>`;
function changeTint(color) {
  tint = color;
  saveTint(tint);
  applyTint(tint);
  $$('[data-tint]').forEach((button) => button.setAttribute('aria-pressed', button.dataset.tint === tint));
  const custom = !tintPresets.some(([, preset]) => preset === tint);
  const label = $('#custom-tint-label');
  label.toggleAttribute('data-selected', custom);
  label.style.setProperty('--swatch', custom ? tint : 'var(--subtle)');
  label.style.setProperty('--swatch-ink', custom ? tintContrast(tint).foreground : 'var(--foreground)');
  $('#custom-tint-icon').innerHTML = icon(custom ? 'check' : 'tint');
  $('#custom-tint').value = tint;
}
$$('[data-tint]').forEach((button) => button.addEventListener('click', () => changeTint(button.dataset.tint)));
$('#custom-tint').addEventListener('input', (event) => changeTint(event.target.value));
changeTint(tint);

async function api(path, options = {}) {
  const response = await fetch(path, options);
  if (response.status === 204) return null;
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail = body.detail;
    throw new Error(typeof detail === 'string' ? detail : Array.isArray(detail) ?
      detail.map((issue) => issue.msg).join(' ') : `Request failed (${response.status}).`);
  }
  return response.json();
}
const json = (payload) => ({ headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload) });
function note(selector, message = '', error = false) {
  const target = $(selector);
  target.textContent = message;
  target.toggleAttribute('data-error', error);
}

let mode = 'live';
const legacySources = {web: 'web', api: 'api', all: 'web,api'}[read('job-origin')] ?? 'web';
const sources = new Set(read('job-sources', legacySources).split(',').filter((source) => source === 'web' || source === 'api'));
let archived = false;
let models = {};
let voiceList = [];
let voiceSelection = '';
let file;
let busy = false;
let live;
let selectedJob;
let jobDetail;
let savedPreview;
let modelSignature;
let voiceSignature;

const settingsDialog = $('#settings');
const settingsPanels = {models: '#models-panel', appearance: '#appearance-panel', voices: '#voices', api: '#api'};
const recordingSheet = $('#recording-sheet');
const narrow = matchMedia('(max-width: 720px)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const sheetGrabber = $('#sheet-grabber');
const jobPane = $('#workspace-detail');
const jobHeading = $('#job-title');
const jobBar = $('#job-bar');
const compactTitle = $('#job-compact-title');
const jobRenameButton = $('[data-rename-recording="job"]');
const captureRenameButton = $('[data-rename-recording="draft"]');
let settingsTab = 'models';
let mainHash = '';

function setJobTitle(text, editable = false) {
  jobHeading.textContent = text;
  compactTitle.textContent = text;
  jobRenameButton.hidden = !editable;
}
function updateJobBar() {
  if ($('#job-detail').hidden) return;
  const title = jobHeading.getBoundingClientRect();
  const overlap = Math.min(jobPane.scrollTop, jobBar.getBoundingClientRect().bottom - title.top);
  let progress = Math.min(1, Math.max(0, overlap / 32));
  if (reducedMotion.matches) progress = Number(progress === 1);
  jobBar.style.setProperty('--job-collapse', progress);
  jobBar.toggleAttribute('data-compact', progress > 0);
}
jobPane.addEventListener('scroll', updateJobBar, {passive: true});
reducedMotion.addEventListener('change', updateJobBar);
new ResizeObserver(updateJobBar).observe($('#job-heading'));
$('#job-back').insertAdjacentHTML('afterbegin', icon('back'));
compactTitle.addEventListener('click', () => {
  jobHeading.focus({preventScroll: true});
  jobPane.scrollTo({top: 0, behavior: reducedMotion.matches ? 'auto' : 'smooth'});
});

function openSettings(tab = 'models') {
  settingsTab = tab;
  for (const [name, panel] of Object.entries(settingsPanels)) $(panel).hidden = tab !== name;
  $$('[data-settings-tab]').forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.settingsTab === tab);
  });
  $('#settings-title').textContent = tab === 'models' && !Object.values(models).some((model) => model.state === 'ready') ?
    'Set up Cospeak' : 'Settings';
  if (!settingsDialog.open) settingsDialog.showModal();
  $('.settings-content').scrollTop = 0;
  if (tab === 'voices') refreshVoices().catch((error) => note('#voice-note', error.message, true));
}

function layoutRecordingEditor(view) {
  const showSheet = narrow.matches && (view === 'draft' || view === 'capture');
  if (!showSheet && recordingSheet.open) recordingSheet.close('navigation');
  const editor = $('#recording-editor');
  const destination = narrow.matches ? $('#sheet-recording') : $('#desktop-recording');
  if (editor.parentElement !== destination) destination.append(editor);
  if (showSheet && !recordingSheet.open) {
    recordingSheet.returnValue = '';
    recordingSheet.showModal();
    destination.scrollTop = 0;
  }
}
narrow.addEventListener('change', () => layoutRecordingEditor($('#workspace-grid').dataset.view));
recordingSheet.addEventListener('close', () => {
  if (recordingSheet.open || recordingSheet.returnValue === 'navigation') return;
  navigate('recent', true);
  (recordingInProgress() ? activeRecordingLink : newRecordingButton).focus({preventScroll: true});
});

let sheetDrag;
sheetGrabber.addEventListener('pointerdown', (event) => {
  if (!event.isPrimary || event.button !== 0) return;
  sheetDrag = {id: event.pointerId, y: event.clientY, time: event.timeStamp};
  sheetGrabber.setPointerCapture(event.pointerId);
  recordingSheet.setAttribute('data-dragging', '');
});
sheetGrabber.addEventListener('pointermove', (event) => {
  if (sheetDrag?.id !== event.pointerId) return;
  recordingSheet.style.setProperty('--sheet-drag', Math.max(0, event.clientY - sheetDrag.y) + 'px');
});
function releaseSheet(event) {
  if (sheetDrag?.id !== event.pointerId) return;
  const distance = event.clientY - sheetDrag.y;
  const fast = distance > 28 && distance / Math.max(1, event.timeStamp - sheetDrag.time) > .55;
  if (event.type === 'pointerup' && (distance > 76 || fast)) recordingSheet.close();
  sheetDrag = undefined;
  recordingSheet.removeAttribute('data-dragging');
  recordingSheet.style.removeProperty('--sheet-drag');
}
sheetGrabber.addEventListener('pointerup', releaseSheet);
sheetGrabber.addEventListener('pointercancel', releaseSheet);

function route() {
  const requested = location.hash.slice(1);
  if (Object.hasOwn(settingsPanels, requested)) {
    history.replaceState(null, '', mainHash || location.pathname + location.search);
    route();
    openSettings(requested);
    return;
  }
  mainHash = location.hash;
  const id = /^job\/([a-f0-9]{32})$/.exec(requested)?.[1];
  const draftId = /^recording\/([a-f0-9]{32})$/.exec(requested)?.[1];
  const view = id ? 'job' : currentDraft(draftId) ? 'capture' : requested === 'new' ? 'draft' : 'list';
  const grid = $('#workspace-grid');
  const changed = view !== grid.dataset.view || id !== selectedJob;
  grid.dataset.view = view;
  $('#draft-panel').hidden = view === 'capture' || view === 'job';
  $('#capture-panel').hidden = view !== 'capture';
  if (view !== 'capture') $('#prior-transcript audio')?.pause();
  $('#job-detail').hidden = view !== 'job';
  layoutRecordingEditor(view);
  selectJob(id);
  updateCapture();
  if (changed) {
    jobPane.scrollTop = 0;
    if (view === 'job') updateJobBar();
    const heading = {draft: '#workspace-title', capture: '#capture-title', job: '#job-title'}[view];
    if (heading && !settingsDialog.open) $(heading).focus({preventScroll: true});
  }
  refreshHistory().catch(historyError);
}
function navigate(view, replace = false) {
  const hash = '#' + view;
  if (hash !== location.hash) history[replace ? 'replaceState' : 'pushState'](null, '', hash);
  route();
}
$('#settings-link').innerHTML = icon('settings');
$('#close-settings').innerHTML = icon('close');
$('#close-recording').innerHTML = icon('close');
$('#settings-link').addEventListener('click', () => openSettings());
$('#engine-state').addEventListener('click', () => openSettings());
$$('[data-settings-tab]').forEach((button) => {
  button.addEventListener('click', () => openSettings(button.dataset.settingsTab));
});
const newRecordingButton = $('#new-recording');
newRecordingButton.insertAdjacentHTML('afterbegin', icon('plus'));
newRecordingButton.addEventListener('click', () => {
  if (recordingInProgress()) return;
  live = undefined;
  selectMode('live');
  navigate('new');
});
addEventListener('hashchange', route);

const ready = (model) => models[model]?.state === 'ready';
function options(select, entries, pick) {
  const choices = entries.map(([value, label, disabled = false]) =>
    `<option value="${esc(value)}"${disabled ? ' disabled' : ''}>${esc(label)}</option>`).join('');
  if (select.innerHTML !== choices) select.innerHTML = choices;
  if (pick != null) select.value = pick;
}
function updateControls() {
  newRecordingButton.disabled = busy;
  const modelSelect = $('#model-select');
  const desired = read('model', mini);
  const available = [mini, pro].filter(ready);
  const selected = available.includes(desired) ? desired : available[0];
  options(modelSelect, [mini, pro].map((model) => [
    model, catalog[model][0] + (ready(model) || mode === 'live' ? '' : ' · setup needed'), mode !== 'live' && !ready(model)
  ]), selected ?? desired);
  modelSelect.disabled = (mode !== 'live' && !selected) || busy || recordingInProgress();
  const voiceSelect = $('#voice-select');
  options(voiceSelect, voiceList.length ? voiceList.map((voice) => [voice.id, voice.name]) : [['', 'No voice available']],
    voiceSelection || voiceList.find((voice) => voice.is_default)?.id || voiceList[0]?.id || '');
  voiceSelect.disabled = !voiceList.length;
  $('#voice-choice').hidden = mode !== 'speech';
  $('#model-choice').hidden = mode === 'speech';
  $$('[data-mode]').forEach((button) => { button.disabled = busy || recordingInProgress(); });
  const button = $('#submit-job');
  const needsSetup = mode === 'speech' ? !ready(raven) : mode === 'transcribe' && !selected;
  const label = mode === 'speech' ? 'Speak' : mode === 'transcribe' ? 'Transcribe' : 'Start';
  button.innerHTML = icon(mode === 'speech' ? 'sound' : mode === 'live' ? 'mic' : 'file') + label;
  button.disabled = busy || recordingInProgress() || (!needsSetup && (
    mode === 'speech' ? !$('#script').value.trim() || !voiceList.length :
      mode === 'transcribe' && !file
  ));
  if (needsSetup) {
    button.innerHTML = icon('download') + 'Set up model';
  }
}
function selectMode(next) {
  mode = next;
  $$('[data-mode]').forEach((button) => button.setAttribute('aria-pressed', button.dataset.mode === mode));
  ['speech', 'transcribe', 'live'].forEach((name) => { $('#' + name + '-input').hidden = mode !== name; });
  note('#work-note');
  updateControls();
}
$$('[data-mode]').forEach((button) => button.addEventListener('click', () => selectMode(button.dataset.mode)));
$('#voice-select').addEventListener('change', (event) => { voiceSelection = event.target.value; });
$('#model-select').addEventListener('change', (event) => save('model', event.target.value));
$('#script').addEventListener('input', updateControls);
$('#script').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !$('#submit-job').disabled) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
});

const drop = $('#drop-zone');
const fileInput = $('#media-file');
function selectFile(next) {
  file = next;
  $('#file-title').textContent = file?.name ?? 'Choose an audio or video file';
  $('#file-hint').textContent = file ? `${(file.size / 1024 ** 2).toFixed(1)} MB · Choose another file` : 'Drop a file here or browse';
  $('#clear-file').hidden = !file;
  if (!file) fileInput.value = '';
  updateControls();
}
$('#choose-file').addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});
fileInput.addEventListener('change', () => { if (fileInput.files[0]) selectFile(fileInput.files[0]); });
$('#clear-file').addEventListener('click', () => selectFile());
drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.setAttribute('data-drag', ''); });
drop.addEventListener('dragleave', (event) => {
  if (!drop.contains(event.relatedTarget)) drop.removeAttribute('data-drag');
});
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.removeAttribute('data-drag');
  if (event.dataTransfer.files[0]) selectFile(event.dataTransfer.files[0]);
});

function showModelIssue(message) {
  const control = $('#engine-state');
  if (control.textContent !== message) control.textContent = message;
  control.hidden = !message;
}
function renderModels() {
  const markup = Object.entries(catalog).map(([id, [name, description, symbol]]) => {
    const state = models[id]?.state;
    const label = {
      waiting: 'Waiting…', loading: 'Starting…', removing: 'Removing…',
      'install-error': 'Retry download', error: 'Retry setup'
    }[state] || 'Download';
    const remove = `<button type="button" class="text-button" data-remove-model="${id}" aria-label="Remove ${name}">Remove</button>`;
    const control = state === 'ready' ? `<span class="model-ready">Ready</span>${remove}` :
      state === 'installing' ? `<span class="model-progress" role="progressbar" aria-label="Downloading ${name}"></span>` :
      `<button type="button" class="button" data-install="${id}" ${!state || ['waiting', 'loading', 'removing'].includes(state) ? 'disabled' : ''}>${label}</button>
        ${state === 'error' ? remove : ''}`;
    return `<article class="model-row"><div class="model-copy"><span class="job-icon">${icon(symbol)}</span><div>
      <h3>${name}</h3><p class="muted">${description}</p>${models[id]?.error ? `<p class="model-error">${esc(models[id].error)}</p>` : ''}
      </div></div><div class="model-control">${control}</div></article>`;
  }).join('');
  if (markup !== modelSignature) {
    $('#models-list').innerHTML = markup;
    modelSignature = markup;
  }
  if (networkReady) {
    const states = Object.values(models).map((model) => model.state);
    const problem = states.some((state) => state === 'error' || state === 'install-error');
    const needsSetup = states.length && states.every((state) => state === 'missing');
    showModelIssue(problem ? 'Model setup needs attention' : needsSetup ? 'Set up models' : '');
  }
}
async function refreshModels() {
  const status = await api('/api/status', {signal: AbortSignal.timeout(4500)}).catch((error) => {
    networkReady = false;
    showModelIssue('Mac unreachable');
    throw error;
  });
  networkReady = true;
  const previousRaven = ready(raven);
  models = status.models;
  renderModels();
  $('#settings-title').textContent = !Object.keys(catalog).some(ready) && settingsTab === 'models' ? 'Set up Cospeak' : 'Settings';
  if (!previousRaven && ready(raven)) await refreshVoices();
  updateControls();
}
$('#models-list').addEventListener('click', async (event) => {
  const remove = event.target.closest('[data-remove-model]');
  if (remove) {
    const model = remove.dataset.removeModel;
    const [name] = catalog[model];
    if (!confirm(`Remove ${name}? You can download it again in Settings.`)) return;
    remove.disabled = true;
    note('#model-note', `Removing ${name}…`);
    try {
      await api('/api/models/' + model, {method: 'DELETE'});
      await refreshModels();
      note('#model-note', `${name} was removed.`);
    } catch (error) {
      note('#model-note', error.message, true);
    } finally {
      remove.disabled = false;
    }
    return;
  }
  const button = event.target.closest('[data-install]');
  if (!button) return;
  const model = button.dataset.install;
  button.disabled = true;
  try {
    models[model] = await api(`/api/models/${model}/install`, { method: 'POST' });
  } catch (error) {
    models[model] = { state: 'install-error', error: error.message };
  }
  renderModels();
});

const jobRows = new Map();
const dayHeadings = new Map();
let visibleJobs = [];
let pinnedJobId;
let cursor;
let historyEpoch = 0;
let older = [];
function historyError(error) {
  if (!networkReady && jobRows.size) return;
  $('#history-empty').hidden = false;
  $('#history-empty').textContent = networkReady ? error.message : 'Connect to your Mac to see synced jobs.';
}
const time = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const date = (value) => time.format(new Date(value));
const clockTime = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'});
const span = (seconds) => {
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${whole % 60}s`;
};
function jobStatus(job) {
  if (job.status === 'running') return job.kind === 'speech' ? 'Generating…' : `${Math.round(job.progress * 100)}% · Transcribing`;
  return {completed: '', failed: 'Failed', queued: 'Queued', cancelled: 'Cancelled'}[job.status] ?? job.status;
}
const archivedFilter = $('#archived-filter');
const historyFilterSummary = $('#history-filter-summary');
historyFilterSummary.innerHTML = icon('filter');
function updateHistoryFilters() {
  save('job-sources', [...sources].join(','));
  $$('[data-source]').forEach((checkbox) => { checkbox.checked = sources.has(checkbox.value); });
  const label = sources.size === 2 ? 'All' : sources.has('web') ? 'Web UI' : sources.has('api') ? 'API' : 'None';
  const summary = $('#source-summary');
  summary.textContent = label;
  summary.setAttribute('aria-label', 'Filter by source, ' + label);
  summary.toggleAttribute('data-active', Boolean(sources.size));
  archivedFilter.checked = archived;
  historyFilterSummary.toggleAttribute('data-active', archived);
  historyFilterSummary.setAttribute('aria-label', archived ? 'Filters, Archived selected' : 'Filters');
}
function reloadHistory() {
  historyEpoch += 1;
  older = [];
  cursor = null;
  renderHistory([]);
  refreshHistory().catch(historyError);
}
$$('[data-source]').forEach((checkbox) => checkbox.addEventListener('change', () => {
  if (checkbox.checked) sources.add(checkbox.value);
  else sources.delete(checkbox.value);
  updateHistoryFilters();
  reloadHistory();
}));
archivedFilter.addEventListener('change', () => {
  archived = archivedFilter.checked;
  updateHistoryFilters();
  navigate('recent');
  reloadHistory();
});
function renderHistory(jobs) {
  visibleJobs = jobs;
  const listedJobs = jobs.filter((job) => job.id !== pinnedJobId);
  const showSource = sources.size > 1;
  const seen = new Set(listedJobs.map((job) => job.id));
  for (const [id, row] of jobRows) {
    if (!seen.has(id)) { row.remove(); jobRows.delete(id); }
  }
  const list = $('#jobs');
  let index = 0;
  let previousDay;
  const usedHeadings = new Set();
  for (const job of listedJobs) {
    const day = jobDay(job.created_at);
    if (day.key !== previousDay) {
      let heading = dayHeadings.get(day.key);
      if (!heading) {
        heading = document.createElement('li');
        heading.className = 'job-day';
        heading.append(document.createElement('h3'));
        dayHeadings.set(day.key, heading);
      }
      heading.firstElementChild.textContent = day.label;
      if (list.children[index] !== heading) list.insertBefore(heading, list.children[index] ?? null);
      usedHeadings.add(day.key);
      previousDay = day.key;
      index += 1;
    }
    let row = jobRows.get(job.id);
    if (!row) {
      row = document.createElement('li');
      const button = document.createElement('a');
      button.className = 'job-summary';
      button.href = '#job/' + job.id;
      row.append(button);
      jobRows.set(job.id, row);
    }
    const button = row.firstElementChild;
    if (selectedJob === job.id) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    if (row.job?.updated_at !== job.updated_at || row.showSource !== showSource) {
      const source = {web: 'Web UI', api: 'API', unknown: 'Earlier job'}[job.origin];
      const fallback = job.kind === 'transcription' && job.status === 'completed' ? 'No speech detected' :
        audioLabel(job.source_label);
      const preview = job.custom_title || job.preview?.trim() || fallback;
      const duration = job.kind === 'speech' ? job.result_duration : job.duration;
      const [symbol, type] = job.kind === 'speech' ? ['sound', 'Text to speech'] :
        job.live ? ['mic', 'Live dictation'] : ['upload', 'Audio upload'];
      const status = job.status === 'running' && job.kind === 'transcription' ?
        `${Math.round(job.progress * 100)}%` : jobStatus(job);
      const meta = [clockTime.format(new Date(job.created_at)), duration > 0 && recordingDuration(duration), showSource && source]
        .filter(Boolean).join(' · ');
      button.innerHTML = `
        <span class="job-icon" role="img" aria-label="${type}" title="${type}">${icon(symbol)}</span>
        <span><span class="job-title">${esc(preview)}</span>
        <span class="job-meta">${esc(meta)}</span></span>
        ${status ? `<span class="job-state" data-state="${esc(job.status)}">${esc(status)}</span>` : ''}`;
      row.job = job;
      row.showSource = showSource;
    }
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] ?? null);
    index += 1;
  }
  for (const [key, heading] of dayHeadings) {
    if (!usedHeadings.has(key)) { heading.remove(); dayHeadings.delete(key); }
  }
  const empty = $('#history-empty');
  empty.hidden = Boolean(jobs.length);
  empty.textContent = !sources.size ? 'Choose a source to see jobs.' :
    archived ? 'No archived jobs.' : 'Your speech and transcripts will appear here when you create a job.';
  $('#more-jobs').hidden = !cursor;
}
let historyRequest = 0;
async function refreshHistory(more = false) {
  if (!sources.size) return;
  const request = ++historyRequest;
  const epoch = historyEpoch;
  const origin = sources.size === 2 ? 'all' : [...sources][0];
  const params = new URLSearchParams({origin, archived});
  if (more && cursor) params.set('before', cursor);
  const data = await api('/api/jobs?' + params);
  if (epoch !== historyEpoch || request !== historyRequest) return;
  if (more) {
    older.push(...data.jobs);
    cursor = data.next;
    const next = new Set(visibleJobs.map((job) => job.id));
    renderHistory([...visibleJobs, ...data.jobs.filter((job) => !next.has(job.id))]);
  } else {
    if (!older.length) cursor = data.next;
    const recent = new Set(data.jobs.map((job) => job.id));
    renderHistory([...data.jobs, ...older.filter((job) => !recent.has(job.id))]);
  }
}
$('#more-jobs').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await refreshHistory(true); } catch (error) { historyError(error); }
  finally { button.disabled = false; }
});

const download = (item, format, label) =>
  `<a href="/api/artifacts/${esc(item.id)}/download?format=${format}">${esc(label)}</a>`;
const player = (item, label) =>
  `<audio controls preload="none" src="${esc(item.audio_url)}" aria-label="${esc(label)}"></audio>`;
const followButton = '<button type="button" class="button follow-playback" aria-label="Follow playback" hidden>Follow</button>';
const continuedAt = (label) => `Continued at ${label}`;
const continuationLine = (time) =>
  `<div class="continuation-line"><span data-timestamp="${esc(time)}">${continuedAt(formatTimestamp(time))}</span></div>`;
function transcriptMarkup(text, segments, breaks) {
  const parts = transcriptParts(text || 'No speech detected.', segments, breaks);
  const html = parts.map((part) => part.time == null ? `<p>${esc(part.text)}</p>` : continuationLine(part.time));
  return `<div class="transcript">${html.join('')}</div>`;
}
const segmentList = '<ol class="segments" tabindex="-1" aria-label="Timestamped transcript"></ol>';
const timestampMarkup = (segments, clock) => segments.length ?
  `<details class="source-text"><summary>Timestamps</summary>${timestampClockControl(clock)}${segmentList}</details>` : '';
function setRecordingTab(views, tab) {
  views.dataset.tab = tab;
  views.querySelectorAll('[data-recording-tab]').forEach((button) => {
    button.setAttribute('aria-pressed', button.dataset.recordingTab === tab);
  });
  views.dispatchEvent(new Event('recording-tab-change'));
}
const recordingTabIcons = {transcript: 'file', timestamps: 'clock', notes: 'notes'};
for (const tab of $$('#job-views [data-recording-tab]')) {
  tab.insertAdjacentHTML('afterbegin', icon(recordingTabIcons[tab.dataset.recordingTab]));
}
function downloadMenu(links) {
  return `<details class="popup-menu download-menu"><summary class="button">${icon('download')}Download</summary><div class="popup-options">${links.join('')}</div></details>`;
}
const notesDownload = '<button type="button" data-job-action="download-notes">Notes (TXT)</button>';
function paneHeader(title, copy, links) {
  const label = `Copy ${title.toLowerCase()}`;
  return `<header class="transcript-header"><h2>${title}</h2><div class="pane-actions">
    <button class="button icon-button" type="button" data-job-action="${copy}" aria-label="${label}" title="${label}"${links.length ? '' : ' disabled'}>${icon('copy')}</button>
    ${links.length ? downloadMenu(links) : ''}</div></header>`;
}
document.addEventListener('pointerdown', (event) => {
  for (const menu of $$('.popup-menu[open]')) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});
document.addEventListener('keydown', (event) => {
  const menu = event.target.closest('.popup-menu[open]');
  if (menu && event.key === 'Escape') {
    event.preventDefault();
    menu.open = false;
    menu.querySelector('summary').focus();
  }
});
document.addEventListener('click', (event) => {
  const option = event.target.closest('.popup-options a, .popup-options button');
  if (option) {
    const menu = option.closest('details');
    menu.open = false;
    menu.querySelector('summary').focus({preventScroll: true});
  }
});
let detailRequest;
let segmentEvents;
let jobTab = 'transcript';
const jobNoteWrites = new Map();
const jobNotesEditor = $('#job-notes');
const captureNotesEditor = $('#capture-notes');
const nativeNotesSizing = CSS.supports('field-sizing', 'content');
function fitNotes(editor) {
  if (nativeNotesSizing || !editor.clientWidth) return;
  editor.style.height = 'auto';
  editor.style.height = `${editor.scrollHeight + editor.offsetHeight - editor.clientHeight}px`;
}
function setNotesText(editor, text) {
  editor.value = text;
  fitNotes(editor);
}
if (!nativeNotesSizing) {
  const widths = new WeakMap();
  const notesResize = new ResizeObserver((entries) => {
    for (const {target, contentRect} of entries) {
      if (widths.get(target) === contentRect.width) continue;
      widths.set(target, contentRect.width);
      fitNotes(target);
    }
  });
  for (const editor of [jobNotesEditor, captureNotesEditor]) {
    editor.addEventListener('input', () => fitNotes(editor));
    notesResize.observe(editor);
  }
}
const noteKey = (id) => `job-notes:${id}`;
const pendingNotes = (id) => jobNoteWrites.get(id)?.text ?? read(noteKey(id), null);
$('#job-notes-header').outerHTML = paneHeader('Notes', 'copy-notes', [notesDownload]);
function updateNoteActions() {
  const empty = !jobNotesEditor.value.trim();
  $('#job-views [data-job-action="copy-notes"]').disabled = empty;
  $('.recording-notes .pane-actions .download-menu').hidden = empty;
  const option = $('#job-actions [data-job-action="download-notes"]');
  if (option) option.hidden = empty;
}

async function saveJobNotes(id, edit) {
  if (edit.saving) return;
  clearTimeout(edit.timer);
  edit.saving = true;
  edit.retryAt = undefined;
  const text = edit.text;
  if (selectedJob === id) note('#job-notes-status', 'Saving…');
  try {
    const response = await fetch(`/api/jobs/${id}/notes`, {method: 'PATCH', ...json({notes: text})});
    if (response.status >= 500) throw new Error('Cospeak is unavailable.');
    if (!response.ok) {
      if (selectedJob === id) note('#job-notes-status', 'Couldn’t save notes.', true);
      return;
    }
    if (jobDetail?.id === id) jobDetail.notes = text;
    if (edit.text === text) {
      jobNoteWrites.delete(id);
      try { if (read(noteKey(id), null) === text) localStorage.removeItem(`cospeak:${noteKey(id)}`); } catch {}
      if (selectedJob === id) note('#job-notes-status', 'Saved');
    }
  } catch {
    edit.retryAt = Date.now() + 5000;
    if (selectedJob === id) note('#job-notes-status', 'Waiting to save…');
  } finally {
    edit.saving = false;
    if (edit.text !== text) void saveJobNotes(id, edit);
  }
}

function queueJobNotes(id, text) {
  const edit = jobNoteWrites.get(id) ?? {};
  jobNoteWrites.set(id, edit);
  edit.text = text;
  edit.retryAt = undefined;
  save(noteKey(id), text);
  clearTimeout(edit.timer);
  edit.timer = setTimeout(() => void saveJobNotes(id, edit), 450);
  note('#job-notes-status', 'Saving…');
}
jobNotesEditor.addEventListener('input', () => {
  updateNoteActions();
  queueJobNotes(selectedJob, jobNotesEditor.value);
});

function styleContinueRecording(job) {
  const actions = $('#job-actions');
  const button = actions.querySelector('[data-job-action="continue"]');
  if (!button) return;
  const today = jobDay(job.source.metadata.captured_at ?? job.created_at).label === 'Today';
  const options = actions.querySelector('.job-more .popup-options');
  button.classList.toggle('button', today);
  button.classList.toggle('primary', today);
  if (today && actions.firstElementChild !== button) actions.prepend(button);
  if (!today && button.parentElement !== options) options.prepend(button);
}

function selectJob(id) {
  if (id === selectedJob) return;
  const pending = jobNoteWrites.get(selectedJob);
  if (pending) void saveJobNotes(selectedJob, pending);
  selectedJob = id;
  jobTab = 'transcript';
  jobDetail = undefined;
  detailRequest = undefined;
  segmentEvents?.abort();
  for (const [rowId, row] of jobRows) {
    if (rowId === id) row.firstElementChild.setAttribute('aria-current', 'page');
    else row.firstElementChild.removeAttribute('aria-current');
  }
  const audio = $('#job-audio');
  audio.querySelector('audio')?.pause();
  audio.replaceChildren();
  delete audio.dataset.source;
  const body = $('#job-body');
  body.hidden = true;
  delete body.dataset.content;
  setNotesText(jobNotesEditor, '');
  note('#job-notes-status');
  setJobTitle(savedPreview?.id === id && id ? defaultRecordingTitle : 'Loading job…');
  $('#job-meta').textContent = '';
  $('#job-status').textContent = '';
  note('#job-note');
  if (id) void refreshJob();
}
async function refreshJob() {
  const id = selectedJob;
  if (!id || detailRequest) return;
  const row = jobRows.get(id)?.job;
  if (jobDetail && !['queued', 'running'].includes(jobDetail.status) &&
      (!row || row.updated_at === jobDetail.updated_at)) {
    styleContinueRecording(jobDetail);
    return;
  }
  const request = detailRequest = {};
  try {
    const job = await api('/api/jobs/' + id);
    if (detailRequest === request) renderJob(job);
  } catch (error) {
    if (detailRequest === request) note('#job-note', error.message, true);
  } finally {
    if (detailRequest === request) detailRequest = undefined;
  }
}
function renderJob(job) {
  jobDetail = job;
  note('#job-note');
  const body = $('#job-body');
  const {result, status, source} = job;
  const audio = job.kind === 'speech' ? result : source;
  const transcript = job.kind === 'transcription' ? result : null;
  if (job.kind === 'transcription') {
    const pending = pendingNotes(job.id);
    const text = pending ?? job.notes ?? '';
    if (jobNotesEditor.value !== text && document.activeElement !== jobNotesEditor) setNotesText(jobNotesEditor, text);
    if (pending !== null && !jobNoteWrites.has(job.id)) queueJobNotes(job.id, pending);
    updateNoteActions();
  }
  const segments = transcript?.metadata.segments ?? [];
  const breaks = source.metadata.continuations ?? [];
  const liveJob = job.kind === 'transcription' && source.metadata.live;
  const pending = ['queued', 'running'].includes(status);
  const title = liveJob ? job.custom_title || defaultRecordingTitle : job.kind === 'speech' ?
    source.text.trim().split(String.fromCharCode(10))[0].slice(0, 100) : audioLabel(source.label);
  setJobTitle(title, liveJob);
  const label = jobStatus(job);
  if ($('#job-status').textContent !== label) $('#job-status').textContent = label;
  $('#job-status').hidden = !label;
  $('#job-status').dataset.state = status;
  $('#job-meta').textContent = [
    catalog[job.model]?.[0] ?? 'Pocket TTS Raven', result?.metadata.voice_name,
    audio?.duration ? span(audio.duration) : '', date(job.created_at)
  ].filter(Boolean).join(' · ');
  const playerSlot = $('#job-audio');
  if (playerSlot.dataset.source !== (audio?.id ?? '')) {
    playerSlot.querySelector('audio')?.pause();
    playerSlot.dataset.source = audio?.id ?? '';
    playerSlot.innerHTML = audio ? player(audio, job.kind === 'speech' ? 'Generated speech' : 'Source audio') + followButton : '';
  }
  const key = [job.id, pending ? 'pending' : status, result?.id, ready(raven), job.archived].join('|');
  if (key === body.dataset.content) {
    styleContinueRecording(job);
    return;
  }
  body.dataset.content = key;
  segmentEvents?.abort();
  const followControl = playerSlot.querySelector('.follow-playback');
  if (followControl) followControl.hidden = true;
  const actions = [];
  const downloads = [];
  const transcriptDownloads = [];
  const timestampDownloads = [];
  if (audio) {
    downloads.push(download(audio, 'wav', 'Audio (WAV)'));
    if (audio.metadata.original_file) downloads.push(download(audio, 'original', 'Original audio'));
  }
  if (transcript) {
    transcriptDownloads.push(download(transcript, 'txt', 'Transcript (TXT)'));
    if (segments.length) timestampDownloads.push(download(transcript, 'srt', 'Subtitles (SRT)'), download(transcript, 'vtt', 'Subtitles (VTT)'));
    downloads.push(...transcriptDownloads, download(transcript, 'json', 'Transcript data (JSON)'), ...timestampDownloads);
  }
  if (job.kind === 'transcription') downloads.push(notesDownload);
  if (downloads.length) actions.unshift(downloadMenu(downloads));
  if (job.kind === 'transcription') {
    if (pending) actions.push('<button class="button" type="button" data-job-action="cancel">Cancel</button>');
    if (['failed', 'cancelled'].includes(status)) actions.push('<button class="button" type="button" data-job-action="retry">Resume transcription</button>');
    if (liveJob && !pending) actions.push('<button class="button" type="button" data-job-action="continue">Continue recording</button>');
  }
  if (job.kind === 'speech') actions.push('<button class="button" type="button" data-job-action="reuse">Use text</button>');
  const more = [];
  if (audio && ready(raven)) more.push('<button type="button" data-job-action="voice">Save as voice</button>');
  more.push(`<button type="button" data-job-action="archive">${job.archived ? 'Restore' : 'Archive'}</button>`);
  if (!pending) more.push('<button type="button" data-job-action="delete">Delete</button>');
  actions.push(`<details class="popup-menu job-more"><summary class="button" aria-label="More actions">${icon('more')}</summary>
    <div class="popup-options">${more.join('')}</div></details>`);
  const preview = !transcript && savedPreview?.id === job.id ? savedPreview.text : '';
  const transcriptView = transcript ? transcriptMarkup(transcript.text, segments, breaks) :
    preview ? `<p class="transcript">${esc(preview)}</p>` : '';
  const hasTranscript = job.kind === 'transcription';
  $('#job-actions').innerHTML = actions.join('');
  if (hasTranscript) updateNoteActions();
  styleContinueRecording(job);
  note('#job-error', job.error ?? '', true);
  $('#job-error').hidden = !job.error;
  const views = $('#job-views');
  views.hidden = !hasTranscript;
  const transcriptPane = $('#job-transcript');
  transcriptPane.innerHTML = hasTranscript ? paneHeader('Transcript', 'copy-transcript', transcriptDownloads) +
    (transcriptView || '<p class="muted">The transcript appears here when it’s ready.</p>') : '';
  const timestampPane = $('#job-timestamps');
  const clock = liveJob && recordingClock(source.metadata);
  if (segments.length) timestampDownloads.push(download(transcript, 'json', 'Transcript data (JSON)'));
  timestampPane.innerHTML = hasTranscript ? paneHeader('Timestamps', 'copy-timestamps', timestampDownloads) +
    (segments.length ? (liveJob ? timestampClockControl(clock) : '') + segmentList :
      `<p class="muted">${transcript ? 'No timestamps available.' : 'Timestamps appear here when they’re ready.'}</p>`) : '';
  const sourceText = $('#job-source-text');
  sourceText.hidden = hasTranscript;
  sourceText.innerHTML = hasTranscript ? '' :
    `<details class="source-text"><summary>Source text</summary><p class="transcript">${esc(source.text)}</p></details>`;
  body.hidden = false;
  if (segments.length) segmentEvents = renderSegments(timestampPane, segments, playerSlot, breaks, clock);
  if (hasTranscript) setRecordingTab(views, jobTab);
}
function timestampClockControl(clock) {
  if (!clock) return '';
  const note = [clock.estimated && '≈ Estimated capture time', clock.incomplete && 'Elapsed time where capture time is unavailable'].filter(Boolean);
  return `<label class="timestamp-clock"><input type="checkbox" data-clock-toggle> Time of day</label>
    ${note.length ? `<p class="muted timestamp-clock-note" data-clock-note hidden>${note.join(' · ')}</p>` : ''}`;
}

function renderSegments(body, segments, playerSlot, breaks, clock) {
  const list = body.querySelector('.segments');
  const details = list.closest('details');
  const views = body.closest('.recording-views');
  const visible = () => details ? details.open : views.dataset.tab === 'timestamps';
  const audio = playerSlot?.querySelector('audio');
  const control = playerSlot?.querySelector('.follow-playback');
  const clockToggle = body.querySelector('[data-clock-toggle]');
  const clockNote = body.querySelector('[data-clock-note]');
  const events = new AbortController();
  const {signal} = events;
  let active = -1;
  let following = true;
  let expectedScroll;
  const rowAt = (index) => list.querySelector(`[data-segment="${index}"]`);
  const scrollPane = () => body.closest('.workspace-detail, .sheet-content');
  const playbackViewport = (pane) => {
    const {top, bottom} = pane.getBoundingClientRect();
    const stickyTop = parseFloat(getComputedStyle(playerSlot).top) || 0;
    return {top: top + stickyTop + playerSlot.offsetHeight, bottom};
  };

  function follow(enabled) {
    following = enabled;
    if (control) control.hidden = enabled;
  }
  function revealActive() {
    const row = rowAt(active)?.getBoundingClientRect();
    const pane = scrollPane();
    if (!row?.height || !visible() || !pane?.clientHeight) return;
    const bounds = playbackViewport(pane);
    if (row.top >= bounds.top && row.bottom <= bounds.bottom) return;
    const top = pane.scrollTop + row.top - bounds.top - Math.max(0, bounds.bottom - bounds.top - row.height) / 2;
    const next = Math.max(0, Math.min(pane.scrollHeight - pane.clientHeight, top));
    if (Math.abs(pane.scrollTop - next) < 1) return;
    pane.scrollTop = next;
    expectedScroll = pane.scrollTop;
  }
  function update() {
    if (!audio || !visible()) return;
    const current = activeSegmentIndex(segments, audio.currentTime);
    if (active !== current) {
      rowAt(active)?.removeAttribute('aria-current');
      rowAt(current)?.setAttribute('aria-current', 'true');
      active = current;
    }
    if (following && !audio.paused) revealActive();
  }
  function showTimestamps() {
    if (!visible()) {
      if (details) follow(true);
      else if (list.children.length && audio && !audio.paused) follow(false);
      return;
    }
    if (!list.children.length) {
      list.innerHTML = timestampEntries(segments, breaks).map(({segment, index, time}) => segment ?
        `<li data-segment="${index}"><button type="button" class="text-button" data-index="${index}" data-timestamp="${esc(segment.start)}" ${audio ? '' : 'disabled'}>${formatTimestamp(segment.start)}</button>
          <span>${esc(segment.text)}</span></li>` :
        `<li class="timestamp-continuation">${continuationLine(time)}</li>`).join('');
      if (clockToggle?.checked) updateTimestampLabels();
    }
    update();
  }
  if (details) details.addEventListener('toggle', showTimestamps, {signal});
  else views.addEventListener('recording-tab-change', showTimestamps, {signal});
  function updateTimestampLabels() {
    const format = clockToggle.checked ? clock.format : formatTimestamp;
    for (const label of list.querySelectorAll('[data-timestamp]')) {
      const time = format(Number(label.dataset.timestamp));
      label.textContent = label.matches('button') ? time : continuedAt(time);
    }
    if (clockNote) clockNote.hidden = !clockToggle.checked;
  }
  clockToggle?.addEventListener('change', updateTimestampLabels, {signal});
  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-index]');
    if (!button || !audio) return;
    follow(true);
    audio.currentTime = segments[Number(button.dataset.index)].start;
    void audio.play().catch(() => {});
    update();
  }, {signal});
  control?.addEventListener('click', () => {
    if (!visible()) views.querySelector('[data-recording-tab="timestamps"]').click();
    follow(true);
    update();
    revealActive();
    (rowAt(active)?.firstElementChild ?? list).focus({preventScroll: true});
  }, {signal});
  if (audio) document.addEventListener('scroll', (event) => {
    const pane = scrollPane();
    if (event.target !== pane) return;
    const automatic = expectedScroll === pane.scrollTop;
    expectedScroll = undefined;
    if (automatic || !following || !visible() || (audio.paused && !audio.currentTime)) return;
    const row = rowAt(active)?.getBoundingClientRect();
    const bounds = playbackViewport(pane);
    if (!row?.height || row.top < bounds.top || row.bottom > bounds.bottom) follow(false);
  }, {signal, capture: true});
  for (const event of ['timeupdate', 'seeked', 'play']) audio?.addEventListener(event, update, {signal});
  return events;
}
$('#job-body').addEventListener('click', async (event) => {
  const tab = event.target.closest('[data-recording-tab]');
  if (tab) {
    jobTab = tab.dataset.recordingTab;
    setRecordingTab($('#job-views'), jobTab);
    return;
  }
  const button = event.target.closest('[data-job-action]');
  if (!button) return;
  const job = jobDetail;
  const action = button.dataset.jobAction;
  button.disabled = true;
  try {
    if (action.startsWith('copy-')) {
      let text = jobNotesEditor.value;
      if (action === 'copy-transcript') text = job.result.text;
      if (action === 'copy-timestamps') {
        const clock = $('#job-timestamps [data-clock-toggle]')?.checked && recordingClock(job.source.metadata);
        const format = clock ? clock.format : formatTimestamp;
        text = timestampEntries(job.result.metadata.segments, job.source.metadata.continuations ?? []).map(({segment, time}) =>
          segment ? `${format(segment.start)}  ${segment.text}` :
            continuedAt(format(time))).join('\n');
      }
      await navigator.clipboard.writeText(text);
      button.innerHTML = icon('check');
      button.setAttribute('aria-label', 'Copied');
      setTimeout(() => {
        button.innerHTML = icon('copy');
        button.setAttribute('aria-label', button.title);
      }, 1200);
    } else if (action === 'download-notes') {
      downloadFile(new Blob([jobNotesEditor.value], {type: 'text/plain;charset=utf-8'}), 'Notes.txt');
    } else if (action === 'reuse') {
      if (recordingInProgress()) throw new Error('Finish your recording first.');
      selectMode('speech');
      navigate('new');
      $('#script').value = job.source.text;
      updateControls();
      $('#script').focus();
    } else if (action === 'continue') {
      await newCapture(job.model, job);
    } else if (action === 'archive' || action === 'delete') {
      if (action === 'delete' && !confirm('Delete this job? This can’t be undone.')) return;
      await api('/api/jobs/' + job.id, action === 'archive' ?
        {method: 'PATCH', ...json({archived: !job.archived})} : {method: 'DELETE'});
      older = older.filter((entry) => entry.id !== job.id);
      if (selectedJob === job.id) navigate('recent');
      reloadHistory();
    } else if (action === 'voice') {
      const sample = job.kind === 'speech' ? job.result : job.source;
      openVoiceForm(sample);
      openSettings('voices');
      voiceForm.elements.namedItem('name').focus();
    } else {
      const updated = await api(`/api/jobs/${job.id}/${action}`, {method: 'POST'});
      if (selectedJob === updated.id) {
        detailRequest = undefined;
        renderJob(updated);
      }
      await refreshHistory();
    }
  } catch (error) {
    note('#job-note', error.message, true);
  } finally {
    button.disabled = false;
    if (action === 'copy-notes') updateNoteActions();
  }
});

function showNewJob(id, replace = false, job) {
  if (archived || !sources.has('web')) {
    archived = false;
    sources.add('web');
    updateHistoryFilters();
    reloadHistory();
  }
  navigate('job/' + id, replace);
  if (job && selectedJob === id) {
    detailRequest = undefined;
    renderJob(job);
  }
}
$('#composer').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || recordingInProgress()) return;
  const model = $('#model-select').value;
  if (mode === 'live') { await newCapture(model || read('model', mini)); return; }
  if (mode === 'speech' ? !ready(raven) : !ready(model)) {
    openSettings();
    return;
  }
  busy = true;
  updateControls();
  try {
    if (mode === 'speech') {
      const text = $('#script').value;
      note('#work-note', 'Generating speech…');
      const result = await api('/api/studio/speech', {method: 'POST', ...json({input: text, voice: $('#voice-select').value})});
      if ($('#script').value === text) $('#script').value = '';
      showNewJob(result.id);
    } else if (mode === 'transcribe') {
      const submitted = file;
      const body = new FormData();
      body.append('file', submitted);
      body.append('model', model);
      note('#work-note', 'Uploading audio…');
      const result = await api('/api/studio/transcriptions', {method: 'POST', body});
      if (file === submitted) selectFile();
      showNewJob(result.id);
    }
  } catch (error) {
    note('#work-note', error.message, true);
  } finally {
    busy = false;
    updateControls();
  }
});

const drafts = new Map();
const uploads = new Set();
const uploadRetry = new Map();
const captureWaveform = $('#mic-waveform');
const activeRecording = $('#active-recording');
const activeRecordingLink = $('#active-recording-link');
const activeRecordingTime = $('#active-recording-time');
const activeRecordingWaveform = $('#active-recording-waveform');
$('#active-recording-icon').innerHTML = icon('mic');
const captureTime = $('#capture-time');
const monitor = createMicMonitor(captureWaveform, $('#mic-level'), activeRecordingWaveform);
const waveformResize = new ResizeObserver(monitor.draw);
waveformResize.observe(captureWaveform);
waveformResize.observe(activeRecordingWaveform);
let networkReady = false;

function recordingInProgress() {
  return ['connecting', 'recording', 'pausing'].includes(live?.phase);
}
function draftRuntime(record) {
  return {record, phase: record.ready ? 'ready' : 'paused', samples: record.samples,
    pending: [], writes: Promise.resolve()};
}
function currentDraft(id) {
  if (!id || !drafts.has(id)) return false;
  if (live?.record.id !== id && !recordingInProgress()) {
    live = draftRuntime(drafts.get(id));
    monitor.reset();
    setNotesText(captureNotesEditor, live.record.notes);
    selectCaptureTab('transcript');
  }
  return Boolean(live);
}
let priorSegmentEvents;
function renderPriorTranscript(record) {
  const slot = $('#prior-transcript');
  if (slot.dataset.record === record.id) return;
  slot.dataset.record = record.id;
  slot.querySelector('audio')?.pause();
  priorSegmentEvents?.abort();
  const prior = record.prior;
  const clock = recordingClock(prior?.clock);
  slot.hidden = !prior;
  slot.innerHTML = prior ? `<h2>Earlier transcript</h2>
    ${prior.audio ? `<div class="prior-audio">${player({audio_url: prior.audio}, 'Earlier recording')}${followButton}</div>` : ''}
    ${transcriptMarkup(prior.text, prior.segments, prior.breaks)}
    ${timestampMarkup(prior.segments, clock)}` : '';
  const line = $('#capture-continuation');
  line.hidden = !record.priorDuration;
  line.innerHTML = record.priorDuration ? continuationLine(record.priorDuration) : '';
  if (prior?.segments.length) {
    priorSegmentEvents = renderSegments(slot, prior.segments, slot.querySelector('.prior-audio'), prior.breaks, clock);
  }
}
function selectCaptureTab(tab) {
  setRecordingTab($('#capture-views'), tab);
}
$('#capture-views').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-recording-tab]');
  if (tab) selectCaptureTab(tab.dataset.recordingTab);
});
captureNotesEditor.addEventListener('input', (event) => {
  if (!live) return;
  live.record.notes = event.target.value;
  void checkpoint(live);
});

function statusFor(capture) {
  if (capture.error) return capture.error;
  switch (capture.phase) {
    case 'connecting': return 'Connecting to microphone…';
    case 'recording': return capture.previewReady ? 'Recording' : 'Recording on this device · Live preview unavailable';
    case 'pausing': return 'Saving audio on this device…';
    case 'syncing': return 'Uploading recording…';
    case 'ready': return networkReady && !ready(capture.record.model) ?
      'Saved on this device · Set up the transcription model to upload' :
      'Saved on this device · Will upload when connected';
    default: return capture.samples ? 'Paused · Saved on this device' : 'Ready to record';
  }
}
function updateRecordingDuration(seconds) {
  const text = formatTimestamp(seconds);
  if (captureTime.textContent === text) return;
  captureTime.textContent = text;
  activeRecordingTime.textContent = text;
  const rowDuration = $(`[data-draft-duration="${live.record.id}"]`);
  if (rowDuration) rowDuration.textContent = recordingDuration(seconds);
}
function updateCapture() {
  const working = recordingInProgress();
  const pinned = working ? live.record : null;
  newRecordingButton.hidden = working;
  activeRecording.hidden = !working;
  if (pinnedJobId !== pinned?.priorJob) {
    pinnedJobId = pinned?.priorJob;
    renderHistory(visibleJobs);
  }
  if (pinned) {
    const href = '#recording/' + pinned.id;
    if (activeRecordingLink.getAttribute('href') !== href) activeRecordingLink.setAttribute('href', href);
    if (location.hash === href) activeRecordingLink.setAttribute('aria-current', 'page');
    else activeRecordingLink.removeAttribute('aria-current');
    const title = $('#active-recording-title');
    const name = pinned.title || defaultRecordingTitle;
    if (title.textContent !== name) title.textContent = name;
    const status = $('#active-recording-status');
    const label = {connecting: 'Connecting…', recording: 'Recording', pausing: 'Saving…'}[live.phase];
    if (status.textContent !== label) status.textContent = label;
    status.dataset.state = live.phase;
  }

  const list = $('#local-drafts');
  const rows = [...drafts.values()]
    .filter((record) => record.id !== pinned?.id)
    .sort((left, right) => right.started - left.started)
    .map((record) => {
      const active = record.id === live?.record.id;
      const status = uploads.has(record.id) ? 'Uploading' : record.ready ? 'Waiting to sync' : 'On this device';
      const selected = active && $('#workspace-grid').dataset.view === 'capture';
      const duration = recordingDuration((record.priorDuration ?? 0) + (active ? live.samples : record.samples) / 16000);
      return `<li><a class="job-summary" href="#recording/${esc(record.id)}" ${selected ? 'aria-current="page"' : ''}>
        <span class="job-icon" title="Live dictation">${icon('mic')}</span><span><span class="job-title">${esc(record.title || defaultRecordingTitle)}</span>
        <span class="job-meta">${esc(date(record.started))} · <span data-draft-duration="${esc(record.id)}">${duration}</span></span></span>
        <span class="job-state" data-state="${active ? esc(live.phase) : 'local'}">${status}</span></a></li>`;
    }).join('');
  if (list.dataset.markup !== rows) {
    list.dataset.markup = rows;
    list.innerHTML = rows;
  }
  list.hidden = archived || !rows;
  if (!live) return;

  const {phase, record} = live;
  const title = record.title || defaultRecordingTitle;
  if ($('#capture-title').textContent !== title) $('#capture-title').textContent = title;
  captureRenameButton.disabled = phase === 'syncing';
  renderPriorTranscript(record);
  const preview = record.preview || (phase === 'recording' && !live.previewReady ?
    'The transcript will appear after this recording syncs.' : 'Waiting for speech…');
  const text = $('#live-copy');
  if (text.textContent !== preview) text.textContent = preview;
  text.toggleAttribute('data-waiting', !record.preview);
  $('#capture-model').textContent = catalog[record.model][0];
  updateRecordingDuration((record.priorDuration ?? 0) + live.samples / 16000);
  const status = statusFor(live);
  if ($('#capture-status').textContent !== status) note('#capture-status', status, Boolean(live.error));
  const pause = $('#capture-pause');
  pause.textContent = phase === 'recording' ? 'Pause' : live.samples ? 'Resume recording' : 'Start';
  pause.disabled = ['connecting', 'pausing', 'syncing'].includes(phase);
  const stop = $('#capture-button');
  stop.innerHTML = phase === 'ready' ? icon('download') + 'Sync now' : icon('stop') + 'Stop';
  stop.disabled = ['connecting', 'pausing', 'syncing'].includes(phase) || (phase === 'paused' && !live.samples);
  $('#local-actions').hidden = working || phase === 'syncing';
  $('#download-draft').disabled = !record.samples;
  captureNotesEditor.disabled = phase === 'syncing';
}

function checkpoint(capture) {
  const part = capture.pending.splice(0);
  const samples = part.reduce((total, frame) => total + frame.byteLength / 2, 0);
  capture.writes = capture.writes.then(async () => {
    const snapshot = {...capture.record, samples: capture.record.samples + samples,
      parts: capture.record.parts + (samples ? 1 : 0)};
    if (snapshot.clockAnchors) {
      snapshot.clockAnchors = snapshot.clockAnchors.filter((anchor) => anchor.offset < snapshot.samples / 16000);
    }
    await saveDraft(snapshot, samples ? new Blob(part) : undefined);
    capture.record.samples = snapshot.samples;
    capture.record.parts = snapshot.parts;
    return true;
  }).catch((error) => {
    closeMicrophone(capture);
    capture.phase = 'paused';
    capture.samples = capture.record.samples;
    if (capture.record.clockAnchors) {
      capture.record.clockAnchors = capture.record.clockAnchors.filter((anchor) => anchor.offset < capture.samples / 16000);
    }
    capture.error = error.name === 'QuotaExceededError' ?
      'This browser ran out of space. The earlier audio is saved on this device.' :
      'The browser could not save more audio. Check the recording before continuing.';
    updateCapture();
    return false;
  });
  return capture.writes;
}

const renameDialog = $('#rename-recording');
const renameForm = $('#rename-form');
const renameInput = renameForm.elements.namedItem('title');
const renameSave = renameForm.querySelector('[type="submit"]');
const renameCancel = $('#cancel-rename');
let renameTarget;

for (const button of [jobRenameButton, captureRenameButton]) {
  button.innerHTML = icon('edit');
  button.addEventListener('click', () => {
    renameTarget = button === captureRenameButton ? {capture: live} : {id: jobDetail.id};
    renameInput.value = renameTarget.capture ? renameTarget.capture.record.title ?? '' : jobDetail.custom_title ?? '';
    note('#rename-note');
    renameDialog.showModal();
    renameInput.select();
  });
}
renameCancel.addEventListener('click', () => renameDialog.close());
renameDialog.addEventListener('cancel', (event) => { if (renameSave.disabled) event.preventDefault(); });
renameForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = renameInput.value.trim();
  const {capture, id} = renameTarget;
  renameSave.disabled = renameCancel.disabled = renameInput.readOnly = true;
  note('#rename-note');
  try {
    if (capture) {
      if ((capture.record.title ?? '') !== title) {
        capture.record.title = title;
        capture.record.titleEdited = true;
      }
      if (!await checkpoint(capture)) throw new Error('Couldn’t save the title on this device.');
      updateCapture();
    } else {
      const change = await api(`/api/jobs/${id}/title`, {method: 'PATCH', ...json({title}), signal: AbortSignal.timeout(6000)});
      if (jobDetail?.id === id) {
        detailRequest = undefined;
        Object.assign(jobDetail, change);
        setJobTitle(change.custom_title || defaultRecordingTitle, true);
      }
      const update = (job) => job.id === id ? {...job, ...change} : job;
      historyRequest += 1;
      older = older.map(update);
      renderHistory(visibleJobs.map(update));
    }
    renameDialog.close();
  } catch (error) {
    note('#rename-note', error.message, true);
  } finally {
    renameSave.disabled = renameCancel.disabled = renameInput.readOnly = false;
  }
});

async function newCapture(model, previous) {
  if (recordingInProgress()) return;
  const initialNotes = previous?.notes ?? '';
  const record = {id: crypto.randomUUID().replaceAll('-', ''), model, started: new Date().toISOString(),
    title: previous?.custom_title ?? '',
    samples: 0, parts: 0, notes: previous ? pendingNotes(previous.id) ?? initialNotes : '', initialNotes,
    preview: '', ready: false,
    priorJob: previous?.id ?? '', priorSource: previous?.source_id ?? '',
    priorDuration: previous?.source?.duration ?? 0,
    prior: previous?.result ? {text: previous.result.text, segments: previous.result.metadata.segments ?? [],
      breaks: previous.source.metadata.continuations ?? [], audio: previous.source.audio_url,
      clock: {clock_anchors: previous.source.metadata.clock_anchors, clock_timezone: previous.source.metadata.clock_timezone}} : null};
  drafts.set(record.id, record);
  currentDraft(record.id);
  navigate('recording/' + record.id);
  await startMicrophone(live);
}

async function startMicrophone(capture) {
  if (capture.phase === 'syncing' || recordingInProgress()) return;
  capture.phase = 'connecting';
  capture.error = '';
  capture.record.ready = false;
  updateCapture();
  updateControls();
  try {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
      throw new Error('Live dictation needs microphone access on localhost or HTTPS.');
    }
    capture.context = new AudioContext();
    await capture.context.resume();
    capture.stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1}, video: false});
    await capture.context.audioWorklet.addModule('/static/recorder-worklet.js');
    if (!await checkpoint(capture)) return;
    capture.node = new AudioWorkletNode(capture.context, 'pcm-recorder');
    capture.input = capture.context.createMediaStreamSource(capture.stream);
    const silence = capture.context.createGain();
    silence.gain.value = 0;
    let clockStart = {offset: capture.samples / 16000, at: new Date().toISOString()};
    capture.input.connect(capture.node).connect(silence).connect(capture.context.destination);
    capture.phase = 'recording';
    capture.node.port.onmessage = ({data}) => {
      if (data?.type === 'flushed') { capture.flush?.(); return; }
      if (capture.phase !== 'recording' && capture.phase !== 'pausing') return;
      if (clockStart) {
        capture.record.clockTimezone ??= Intl.DateTimeFormat().resolvedOptions().timeZone;
        (capture.record.clockAnchors ??= []).push(clockStart);
        clockStart = null;
      }
      capture.samples += data.byteLength / 2;
      capture.pending.push(data);
      const elapsed = (capture.record.priorDuration ?? 0) + capture.samples / 16000;
      updateRecordingDuration(elapsed);
      monitor.push(data);
      if (capture.pending.length >= 10) void checkpoint(capture);
      if (capture.previewReady) {
        if (capture.socket.bufferedAmount <= 2 * 1024 ** 2) capture.socket.send(data);
        else closePreview(capture);
      }
      if (elapsed >= 4 * 3600 && capture.phase === 'recording') void stopRecording(capture);
    };
    navigator.storage?.persist?.().catch(() => {});
    connectPreview(capture);
  } catch (error) {
    closeMicrophone(capture);
    capture.phase = 'paused';
    capture.error = error.message;
  } finally {
    updateCapture();
    updateControls();
  }
}

function closePreview(capture) {
  capture.previewReady = false;
  const socket = capture.socket;
  capture.socket = undefined;
  socket?.close();
}
function connectPreview(capture) {
  if (capture.socket || capture.phase !== 'recording' || !networkReady || !ready(capture.record.model)) return;
  const endpoint = new URL('/api/studio/transcriptions/live', location.href);
  endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = capture.socket = new WebSocket(endpoint);
  const prior = capture.record.preview;
  const timeout = setTimeout(() => { if (capture.socket === socket && !capture.previewReady) closePreview(capture); }, 6000);
  socket.onopen = () => socket.send(JSON.stringify({
    preview_only: true, model: capture.record.model, sample_rate: 16000, encoding: 'pcm_s16le'
  }));
  socket.onmessage = ({data}) => {
    if (capture.socket !== socket) return;
    const message = JSON.parse(data);
    if (message.type === 'error') closePreview(capture);
    if (message.type === 'ready') capture.previewReady = true;
    if (message.type === 'partial' && message.text) {
      const transcript = $('#live-copy');
      const following = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 32;
      capture.record.preview = [prior, message.text].filter(Boolean).join('\n');
      updateCapture();
      if (following) transcript.scrollTop = transcript.scrollHeight;
    } else {
      updateCapture();
    }
  };
  socket.onclose = () => {
    clearTimeout(timeout);
    if (capture.socket === socket) {
      capture.socket = undefined;
      capture.previewReady = false;
      updateCapture();
    }
  };
}
function closeMicrophone(capture) {
  closePreview(capture);
  capture.stream?.getTracks().forEach((track) => track.stop());
  capture.node?.disconnect();
  capture.input?.disconnect();
  if (capture.context?.state !== 'closed') capture.context?.close().catch(() => {});
}

async function pauseRecording(capture) {
  if (capture.phase !== 'recording') return true;
  capture.phase = 'pausing';
  updateCapture();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 500);
    capture.flush = () => { clearTimeout(timer); resolve(); };
    capture.node.port.postMessage('flush');
  });
  closeMicrophone(capture);
  capture.phase = 'paused';
  const persisted = await checkpoint(capture);
  updateCapture();
  updateControls();
  return persisted;
}
async function stopRecording(capture) {
  if (!await pauseRecording(capture)) return;
  if (capture.record.samples < 16000 && (!capture.record.priorJob || !capture.record.samples)) {
    capture.error = 'Record at least one second before saving.';
    updateCapture();
    return;
  }
  capture.record.ready = true;
  capture.error = '';
  capture.phase = 'ready';
  const persisted = await checkpoint(capture);
  updateCapture();
  if (persisted) void syncDraft(capture.record);
}
async function syncDraft(record, manual = false) {
  if (uploads.has(record.id) || !record.ready) return;
  if (renameDialog.open && renameTarget?.capture?.record === record) return;
  if ((!networkReady || !ready(record.model)) && !manual) return;
  const capture = live?.record.id === record.id ? live : undefined;
  if (capture && recordingInProgress()) return;
  uploads.add(record.id);
  if (capture) {
    capture.phase = 'syncing';
    capture.error = '';
  }
  updateCapture();
  try {
    if (capture) await capture.writes;
    const form = new FormData();
    form.append('file', await draftAudio(record));
    form.append('capture_id', record.id);
    form.append('model', record.model);
    form.append('notes', record.notes);
    const firstAnchor = record.clockAnchors?.[0];
    form.append('captured_at', firstAnchor?.offset === 0 ? firstAnchor.at : record.started);
    if (firstAnchor) {
      form.append('clock_anchors', JSON.stringify(record.clockAnchors));
      if (record.clockTimezone) form.append('clock_timezone', record.clockTimezone);
    }
    if (record.titleEdited) {
      form.append('title', record.title);
      form.append('title_changed', 'true');
    }
    if (record.priorJob) {
      form.append('job_id', record.priorJob);
      form.append('source_id', record.priorSource);
      if (typeof record.initialNotes === 'string') form.append('notes_changed', String(record.notes !== record.initialNotes));
    }
    const job = await api('/api/studio/recordings', {method: 'POST', body: form});
    await removeDraft(record.id);
    drafts.delete(record.id);
    const showing = location.hash === '#recording/' + record.id;
    if (live?.record.id === record.id) live = undefined;
    if (showing) {
      savedPreview = {id: job.id, text: record.preview};
      showNewJob(job.id, true, job);
    } else {
      void refreshHistory().catch(historyError);
    }
  } catch (error) {
    uploadRetry.set(record.id, Date.now() + 12000);
    if (capture) {
      capture.phase = 'ready';
      if (manual || networkReady) capture.error = error.message + ' Audio is saved on this device.';
    }
  } finally {
    uploads.delete(record.id);
    updateCapture();
    updateControls();
  }
}
$('#capture-pause').addEventListener('click', () => {
  if (live.phase === 'recording') void pauseRecording(live);
  else void startMicrophone(live);
});
$('#capture-button').addEventListener('click', () => {
  if (live.phase === 'ready') void syncDraft(live.record, true);
  else void stopRecording(live);
});
function downloadFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$('#download-draft').addEventListener('click', async () => {
  try {
    const draft = live;
    await draft.writes;
    downloadFile(await draftAudio(draft.record), 'Live dictation.wav');
  } catch (error) { note('#capture-status', error.message, true); }
});
$('#discard-draft').addEventListener('click', async () => {
  const draft = live;
  if (recordingInProgress() || uploads.has(draft.record.id)) return;
  if (draft.record.samples && !confirm('Discard this local recording?')) return;
  await draft.writes;
  await removeDraft(draft.record.id);
  drafts.delete(draft.record.id);
  live = undefined;
  navigate('recent', true);
});
addEventListener('online', () => void refreshModels().catch(() => {}));
addEventListener('offline', () => {
  networkReady = false;
  showModelIssue('Mac unreachable');
  if (live) closePreview(live);
  updateCapture();
});

const voiceForm = $('#voice-form');
let voiceSource;
function openVoiceForm(source) {
  voiceSource = source;
  voiceForm.reset();
  voiceForm.hidden = false;
  const fileInput = voiceForm.elements.namedItem('file');
  fileInput.required = !source;
  fileInput.closest('label').hidden = Boolean(source);
  $('#toggle-voice-form').setAttribute('aria-expanded', true);
  note('#voice-note', source ? `Using audio from ${source.label}.` : '');
  if (settingsDialog.open && settingsTab === 'voices') voiceForm.elements.namedItem('name').focus();
}
function closeVoiceForm() {
  voiceForm.reset();
  voiceForm.hidden = true;
  voiceSource = undefined;
  $('#toggle-voice-form').setAttribute('aria-expanded', false);
}
$('#toggle-voice-form').addEventListener('click', () => {
  if (voiceForm.hidden) openVoiceForm();
  else closeVoiceForm();
});
voiceForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = voiceForm.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const body = new FormData(voiceForm);
    note('#voice-note', 'Saving voice…');
    if (voiceSource) {
      await api('/api/voices', {method: 'POST', ...json({
        artifact_id: voiceSource.id, name: body.get('name'), start: Number(body.get('start')),
        duration: Number(body.get('duration')), consent: body.get('consent') === 'true'
      })});
    } else {
      await api('/api/studio/voices', {method: 'POST', body});
    }
    closeVoiceForm();
    note('#voice-note', 'Voice saved. It’s ready to use.');
    await refreshVoices();
  } catch (error) {
    note('#voice-note', error.message, true);
  } finally {
    button.disabled = false;
  }
});
async function refreshVoices() {
  voiceList = await api('/api/voices');
  if (!voiceList.some((voice) => voice.id === voiceSelection)) voiceSelection = '';
  const markup = voiceList.map((voice) => `<article class="voice-row">
    <div><h2>${esc(voice.name)}</h2><p class="muted">${voice.is_default ? 'Default · ' : ''}${voice.id === 'alba' ? 'Built in' : `${span(voice.duration)} sample`}</p></div>
    ${player(voice, `Sample of ${voice.name}`)}
    <div class="voice-actions">
      ${!voice.is_default ? `<button type="button" class="button" data-default="${esc(voice.id)}">Make default</button>` : ''}
      <button type="button" class="button" data-copy-id="${esc(voice.id)}">Copy ID</button>
    </div>
  </article>`).join('') || '<p class="empty">Set up Raven to get the built-in Alba voice, or add your own sample.</p>';
  if (markup !== voiceSignature) {
    $('#voice-list').innerHTML = markup;
    voiceSignature = markup;
  }
  updateControls();
}
$('#voice-list').addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  button.disabled = true;
  try {
    if (button.dataset.copyId) {
      await navigator.clipboard.writeText(button.dataset.copyId);
      button.textContent = 'Copied';
    } else if (button.dataset.default) {
      const voice = voiceList.find((item) => item.id === button.dataset.default);
      await api('/api/voices/' + voice.id, {method: 'PATCH', ...json({
        name: voice.name, description: voice.description, is_default: true
      })});
      voiceSelection = '';
      await refreshVoices();
    }
  } catch (error) {
    note('#voice-note', error.message, true);
  } finally {
    button.disabled = false;
  }
});

$('#api-speech').textContent = [
  `curl ${location.origin}/v1/audio/speech`,
  "  -H 'Content-Type: application/json'",
  "  -d '{\"voice\":\"alba\",\"input\":\"Hello from Cospeak.\"}'",
  "  --output speech.wav"
].join(' ' + String.fromCharCode(92) + '\n');
$('#api-transcribe').textContent = [
  `curl ${location.origin}/v1/transcription-jobs`,
  "  -F 'file=@recording.m4a'",
  "  -F 'model=fluid-speech-pro'"
].join(' ' + String.fromCharCode(92) + '\n');
$$('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent);
    note('#api-note', 'Copied to clipboard.');
  } catch (error) { note('#api-note', error.message, true); }
}));

updateHistoryFilters();
try {
  for (const draft of await listDrafts()) drafts.set(draft.id, draft);
} catch (error) {
  note('#work-note', error.message, true);
}
navigator.serviceWorker?.register('/service-worker.js').catch(() => {});
route();
selectMode('live');
renderModels();
try {
  await Promise.all([refreshModels(), refreshVoices()]);
  if (!location.hash && !read('visited') && Object.values(models).every((model) => model.state === 'missing')) {
    openSettings();
  }
  save('visited', 'yes');
} catch (error) {
  note('#work-note', error.message, true);
}
async function poll() {
  await refreshModels().catch(() => {});
  if (live) connectPreview(live);
  if (networkReady) {
    for (const [id, edit] of jobNoteWrites) {
      if (edit.retryAt <= Date.now()) void saveJobNotes(id, edit);
    }
  }
  if (!uploads.size) {
    const pending = [...drafts.values()].find((draft) =>
      draft.ready && ready(draft.model) && (uploadRetry.get(draft.id) ?? 0) <= Date.now());
    if (pending) void syncDraft(pending);
  }
  if (!$('#more-jobs').disabled) {
    await refreshHistory().catch(historyError);
    await refreshJob();
  }
  setTimeout(poll, busy || Object.values(models).some((model) => ['waiting', 'installing', 'loading'].includes(model.state)) ? 900 : 2200);
}
setTimeout(poll, 900);
