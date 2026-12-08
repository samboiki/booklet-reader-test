// The screens of the reader app: choose a picture, read it, look after the model.
import {APP_VERSION, DETAILS, LIBRARY, MODEL, PIECES, PIECE_MAX_SIDE} from './config.js';
import {
  cutIntoBands, downloadProgress, explainProblem, fitInside, formatBytes, formatDuration,
} from './logic.js';
import * as store from './model-store.js';
import * as reader from './reader.js';

const $ = (id) => document.getElementById(id);

const state = {
  blocker: null,       // why this device cannot run the model, in plain words
  gpu: '',             // the graphics chip, as the browser names it
  free: null,          // how many more bytes the browser allows this app to keep, when it tells
  have: 0,             // bytes of the model on this device
  download: null,      // the running download: {job, startHave, startTime, waiting}
  modelProblem: null,  // what went wrong with the last download, in plain words
  picture: null,       // the chosen picture: {blob, name, address}
  busy: false,         // a reading is going on
  stopAsked: false,
  readings: [],        // the text of each finished piece, in page order
  installOffer: null,  // the browser's offer to install the app, when it makes one
  missing: [],         // what is not kept on this device yet, and is needed to read with no internet
};

// ---------------------------------------------------------------- small helpers

function remembered(name, allowed, fallback) {
  try {
    const saved = Number(localStorage.getItem(name) ?? Number.NaN);
    return allowed.includes(saved) ? saved : fallback;
  } catch {
    return fallback;   // the browser keeps no settings (private window): use the usual value
  }
}

function remember(name, value) {
  try {
    localStorage.setItem(name, String(value));
  } catch {
    // the browser keeps no settings (private window): the choice lasts for this visit only
  }
}

/**
 * Keep the screen on while long work runs. Returns the function that lets it sleep again.
 * The browser drops the hold whenever the page is hidden, so it is taken again each time the page comes back.
 */
function holdScreenOn() {
  let lock = null;
  let wanted = true;
  const take = async () => {
    if (!wanted || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    if (lock && !lock.released) return;
    try {
      const taken = await navigator.wakeLock.request('screen');
      if (wanted) lock = taken;
      else taken.release().catch(() => {});
    } catch {
      // the browser said no (for example on low battery): the work goes on without it
    }
  };
  document.addEventListener('visibilitychange', take);
  take();
  return () => {
    wanted = false;
    document.removeEventListener('visibilitychange', take);
    lock?.release().catch(() => {});
    lock = null;
  };
}

/** Resolves once the app's keeper (its service worker) looks after this page: what is loaded after that is kept. */
function keeperReady() {
  if (!navigator.serviceWorker || navigator.serviceWorker.controller) return Promise.resolve();
  return new Promise((resolve) => {
    navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {once: true});
    setTimeout(resolve, 15000);   // no keeper on this visit: go on without it
  });
}

function tell(id, text, isProblem = false) {
  $(id).textContent = text;
  $(id).classList.toggle('problem', isProblem);
}

async function copy(text, button) {
  button.dataset.label ??= button.textContent;   // the button's own words, also when it is pressed twice quickly
  clearTimeout(Number(button.dataset.timer));
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Could not copy: select the text and copy it by hand';
  }
  button.dataset.timer = String(setTimeout(() => { button.textContent = button.dataset.label; }, 2500));
}

function show(screen) {
  for (const name of ['read', 'model']) {
    $(`screen-${name}`).hidden = name !== screen;
    if (name === screen) $(`menu-${name}`).setAttribute('aria-current', 'page');
    else $(`menu-${name}`).removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------- this device

async function checkDevice() {
  if (!window.isSecureContext) {
    state.blocker = 'This page was not opened through a protected address (https), so the browser will not '
      + 'let the model run. Open the app from its https address.';
    return;
  }
  if (!navigator.gpu) {
    state.blocker = 'This browser cannot use the graphics chip of the device (WebGPU), and the model needs it. '
      + 'Use Chrome on Android, or Safari on an iPad or iPhone with system version 26 or newer.';
    return;
  }
  try {
    // Asked for the same way Google's library asks, so the chip named here is the one the model runs on.
    const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
    if (!adapter) {
      state.blocker = 'The browser found no graphics chip on this device that the model can use.';
      return;
    }
    const info = adapter.info ?? {};
    state.gpu = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'found, not named';
  } catch (error) {
    state.blocker = `The browser could not reach the graphics chip of this device: ${explainProblem(error)}`;
  }
}

function deviceLines() {
  const memory = navigator.deviceMemory;
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return [
    `App ${APP_VERSION}, ${LIBRARY}, ${MODEL.label}`,
    `Browser: ${navigator.userAgent}`,
    `Graphics chip: ${state.gpu || 'none found'}`,
    `Memory: ${memory ? `${memory} GB${memory >= 8 ? ' or more' : ''} (rounded by the browser)` : 'the browser does not tell'}`,
    `Space the browser allows the app: ${state.free === null ? 'the browser does not tell' : `${formatBytes(state.free)} (not the free space of the device)`}`,
    `Opened as an installed app: ${installed ? 'yes' : 'no'}`,
    `Works with no internet: ${state.missing.length === 0 ? 'yes' : `not yet. Still to come onto this device: ${state.missing.join(', ')}`}`,
    `Protected address: ${window.isSecureContext ? 'yes' : 'no'}`,
  ];
}

/**
 * What is not kept on this device yet and is needed to read with no internet. It is looked up, not assumed:
 * a browser can refuse to keep a file without telling the app.
 */
async function missingForNoInternet() {
  const missing = [];
  if (!navigator.serviceWorker?.controller) missing.push('the app itself');
  if (state.have !== MODEL.bytes) missing.push('the model');
  let runtimeKept = false;
  try {
    for (const name of await caches.keys()) {
      const kept = await (await caches.open(name)).keys();
      if (kept.some((request) => /\/vendor\/litert-lm\/wasm\/[^/]+\.wasm$/.test(new URL(request.url).pathname))) runtimeKept = true;
    }
  } catch {
    // this browser keeps no copies of files at all
  }
  if (!runtimeKept) missing.push('the program that runs it');
  return missing;
}

async function renderDevice() {
  state.free = await store.spaceAllowed().catch(() => null);
  state.missing = await missingForNoInternet();
  $('device').textContent = deviceLines().join('\n');
}

// ---------------------------------------------------------------- the model on this device

function renderModel() {
  const complete = state.have === MODEL.bytes;
  const running = state.download !== null;
  const size = formatBytes(MODEL.bytes);
  $('download-bar').value = Math.min(1, state.have / MODEL.bytes);
  let line;
  if (running && state.download.waiting !== null) {
    line = `Waiting for the connection: the app tries again by itself in ${formatDuration(state.download.waiting * 1000)}. `
      + `${formatBytes(state.have)} of ${size} is on this device.`;
  } else if (running) {
    const progress = downloadProgress(state.have, MODEL.bytes,
      state.have - state.download.startHave, performance.now() - state.download.startTime);
    line = `Downloading: ${formatBytes(state.have)} of ${size} (${Math.floor(progress.share * 100)}%)`;
    if (progress.secondsLeft !== null) {
      line += `, ${formatBytes(Math.round(progress.bytesPerSecond))} a second, about ${formatDuration(progress.secondsLeft * 1000)} left`;
    }
  } else if (complete) {
    line = `On this device and ready (${size}).`;
  } else if (state.have > 0) {
    line = `Paused. ${formatBytes(state.have)} of ${size} is on this device.`;
  } else {
    line = 'Not on this device yet.';
  }
  const short = !complete && !running && state.free !== null && state.free < MODEL.bytes - state.have;
  if (short) {
    line += ` The browser allows this app ${formatBytes(state.free)} more, less than the `
      + `${formatBytes(MODEL.bytes - state.have)} still to download.`;
  }
  // Without the reason, a missing Download button would be a riddle on a device that cannot run the model.
  const problem = [complete ? null : state.blocker, state.modelProblem].filter(Boolean).join(' ');
  tell('model-state', problem ? `${line} ${problem}` : line, Boolean(problem));
  // For a screen reader: said once when the state changes, not with every step of the download.
  const waiting = running && state.download.waiting !== null;
  const said = problem
    || (waiting ? 'The connection was lost. The app is trying again by itself.' : running ? 'The download is running.' : line);
  if ($('model-said').textContent !== said) $('model-said').textContent = said;
  $('download').hidden = complete || running || Boolean(state.blocker);
  $('download').textContent = state.have > 0 ? 'Carry on with the download' : `Download (${size})`;
  $('pause').hidden = !running;
  $('remove').hidden = running || state.busy || state.have === 0;
}

function renderNotice() {
  const ready = state.have === MODEL.bytes || reader.startedDetail() !== null;
  let text = null;
  if (state.blocker) text = state.blocker;
  else if (!ready) text = 'The reading model is not on this device yet. It is downloaded once; after that the app reads pages with no internet.';
  $('notice').hidden = text === null;
  $('notice-text').textContent = text ?? '';
  $('notice-action').hidden = Boolean(state.blocker);
  $('read').disabled = !(state.picture && !state.busy && !state.blocker && ready);
}

async function refreshModel() {
  try {
    state.have = await store.bytesOnDevice(MODEL);
  } catch (error) {
    state.blocker ??= explainProblem(error);
  }
  await renderDevice();
  renderModel();
  renderNotice();
}

async function startDownload() {
  if (state.download) return;
  state.modelProblem = null;
  // Nothing may wait between the check above and the line that sets state.download: a second press must find it set.
  const letSleep = holdScreenOn();
  try {
    const job = store.download(MODEL, (have, waiting) => {
      state.have = have;
      const run = state.download;
      if (run) {
        // After a wait the speed is measured afresh: the time spent waiting says nothing about the time left.
        if (run.waiting !== null && waiting === null) Object.assign(run, {startHave: have, startTime: performance.now()});
        run.waiting = waiting;
      }
      renderModel();
    });
    state.download = {job, startHave: state.have, startTime: performance.now(), waiting: null};
    renderModel();
    // Ask the browser not to clear the model away by itself when the device runs short of space.
    navigator.storage.persist?.().catch(() => {});
    // The runtime is needed for the first reading. Loading it now keeps a copy for use with no internet,
    // but only once the app's keeper looks after this page: what is loaded before that is not kept.
    keeperReady().then(() => reader.loadRuntime()).then(renderDevice)
      .catch((error) => console.warn('The runtime could not be loaded yet.', error));
    state.have = await job.finished;
  } catch (error) {
    state.modelProblem = explainProblem(error);
    if (state.modelProblem) console.error(error);
  } finally {
    letSleep();
    state.download = null;
    await refreshModel();
  }
}

async function removeModel() {
  if (state.busy || state.download) return;   // the model is in use: deleting it now would pull it from under the work
  const size = formatBytes(MODEL.bytes);
  if (!confirm(`Delete the model from this device? To read pages again you would have to download ${size} once more.`)) return;
  try {
    await reader.stopEngine();
    await store.removeModel(MODEL);
    state.modelProblem = null;
  } catch (error) {
    state.modelProblem = explainProblem(error);
    console.error(error);
  }
  await refreshModel();
}

// ---------------------------------------------------------------- the picture

function usePicture(blob, name) {
  if (state.picture) URL.revokeObjectURL(state.picture.address);
  state.picture = {blob, name, address: URL.createObjectURL(blob)};
  $('preview').src = state.picture.address;
  $('preview').hidden = false;
  tell('picture-facts', `${name}, ${formatBytes(blob.size)}`);
  renderNotice();
}

function pickedPicture(event) {
  const file = event.target.files[0];
  if (file) usePicture(file, file.name || 'Photo');
  event.target.value = '';   // so the same picture can be picked again
}

async function useSample() {
  try {
    const response = await fetch('./sample/page.jpg');
    if (!response.ok) throw new Error(`The sample page could not be opened (error ${response.status}).`);
    usePicture(await response.blob(), 'Sample page (made up)');
  } catch (error) {
    tell('picture-facts', explainProblem(error), true);
  }
}

/** Open the picture the right way up, cut it into pieces and shrink each piece to what the model can use. */
async function cutPicture(blob, pieces) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'});
  } catch (error) {
    throw new Error('This picture cannot be opened here. Take it with "Take a picture", or choose a JPEG or PNG picture.', {cause: error});
  }
  try {
    const cut = [];
    for (const band of cutIntoBands(bitmap.width, bitmap.height, pieces)) {
      const size = fitInside(band.width, band.height, PIECE_MAX_SIDE);
      const canvas = Object.assign(document.createElement('canvas'), size);
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(bitmap, band.x, band.y, band.width, band.height, 0, 0, size.width, size.height);
      const jpeg = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.92); });
      canvas.width = 0;   // hands the memory back at once, which matters on a phone
      canvas.height = 0;
      if (!jpeg) throw new Error('The picture could not be prepared for the model.');
      cut.push({blob: jpeg, ...size});
    }
    return {pieces: cut, width: bitmap.width, height: bitmap.height};
  } finally {
    bitmap.close();
  }
}

// ---------------------------------------------------------------- the reading

function showReading(textSoFar = null) {
  const texts = textSoFar === null ? state.readings : [...state.readings, textSoFar];
  const box = $('reading');
  box.value = texts.join('\n\n');
  if (textSoFar !== null) box.scrollTop = box.scrollHeight;
  $('copy-reading').disabled = box.value === '';
}

function showFacts(lines) {
  $('facts').textContent = [...lines, ...deviceLines()].join('\n');
  $('copy-facts').disabled = false;
}

function renderBusy() {
  $('stop').hidden = !state.busy;
  for (const id of ['take', 'choose', 'sample', 'pieces', 'detail']) $(id).disabled = state.busy;
  renderModel();   // "Delete from this device" is not offered while the model is in use
  renderNotice();
}

function pieceLine(index, piece, result, milliseconds) {
  const parts = [`Piece ${index + 1}: ${piece.width} x ${piece.height} pixels, ${formatDuration(milliseconds)}`];
  if (result.speed) {
    parts.push(`picture and question ${result.speed.questionTokens} tokens`);
    parts.push(`answer ${result.speed.answerTokens} tokens at ${result.speed.answerTokensPerSecond.toFixed(1)} a second`);
  }
  if (result.cutShort) parts.push('CUT SHORT: the answer reached its longest length, so read the page in more pieces');
  return parts.join(', ');
}

async function read() {
  if (state.busy || !state.picture) return;
  const pieces = Number($('pieces').value);
  const detail = Number($('detail').value);
  state.busy = true;
  state.stopAsked = false;
  state.readings = [];
  showReading();
  renderBusy();
  tell('progress', 'Preparing the picture.');
  const letSleep = holdScreenOn();
  const lines = [];
  const began = performance.now();
  try {
    const cut = await cutPicture(state.picture.blob, pieces);
    lines.push(`Picture: ${state.picture.name}, ${cut.width} x ${cut.height} pixels, read ${cut.pieces.length === 1 ? 'as a whole' : `in ${cut.pieces.length} pieces`}`);
    lines.push(`Picture detail: ${DETAILS.find((option) => option.value === detail).label}`);

    const alreadyStarted = reader.startedDetail() === detail;
    if (!alreadyStarted) tell('progress', 'Starting the model. The first start takes the longest: a minute or more on a phone.');
    const startBegan = performance.now();
    const engine = await reader.startEngine(() => store.modelFile(MODEL), detail);
    if (!alreadyStarted) lines.push(`Model start: ${formatDuration(performance.now() - startBegan)}`);

    for (const [index, piece] of cut.pieces.entries()) {
      if (state.stopAsked) break;
      tell('progress', cut.pieces.length === 1 ? 'Reading the page.' : `Reading piece ${index + 1} of ${cut.pieces.length}.`);
      const pieceBegan = performance.now();
      const result = await reader.readPicture(engine, piece.blob, showReading);
      state.readings.push(result.text.trim());
      lines.push(pieceLine(index, piece, result, performance.now() - pieceBegan));
      showReading();
    }
    lines.push(`Whole reading: ${formatDuration(performance.now() - began)}`);
    tell('progress', state.stopAsked ? 'Stopped.' : 'Done.');
  } catch (error) {
    if (state.stopAsked) {
      tell('progress', 'Stopped.');
    } else {
      console.error(error);
      const why = explainProblem(error) ?? 'The work was stopped.';
      lines.push(`FAILED: ${why}`);
      // The library keeps one link to the graphics chip for as long as the page is open. When that link has
      // broken, no new try can work until the app is opened afresh, so the text says what to do.
      tell('progress', `The reading failed: ${why}${/[.!?]$/.test(why) ? '' : '.'} `
        + 'If it fails again, close the app completely and open it again.', true);
      // A model that failed may be left in a bad state. Stopping it lets the next try start the model afresh.
      await reader.stopEngine().catch((stopError) => console.warn('The model did not stop cleanly.', stopError));
    }
  } finally {
    letSleep();
    showFacts(lines);
    state.busy = false;
    renderBusy();
    renderDevice();   // a first reading brings the runtime onto the device
  }
}

function stop() {
  state.stopAsked = true;
  tell('progress', reader.startedDetail() === null ? 'Stopping as soon as the model has started.' : 'Stopping.');
  reader.stopReading();
}

// ---------------------------------------------------------------- start

function wire() {
  for (const count of PIECES) $('pieces').add(new Option(count === 1 ? 'the whole page at once' : `${count} pieces`, String(count)));
  for (const option of DETAILS) $('detail').add(new Option(option.label, String(option.value)));
  $('pieces').value = String(remembered('pieces', PIECES, PIECES[0]));
  $('detail').value = String(remembered('detail', DETAILS.map((option) => option.value), DETAILS[0].value));
  $('pieces').addEventListener('change', () => remember('pieces', $('pieces').value));
  $('detail').addEventListener('change', () => remember('detail', $('detail').value));
  $('model-size').textContent = formatBytes(MODEL.bytes);

  $('menu-read').addEventListener('click', () => show('read'));
  $('menu-model').addEventListener('click', () => show('model'));
  $('notice-action').addEventListener('click', () => show('model'));

  $('take').addEventListener('click', () => $('camera').click());
  $('choose').addEventListener('click', () => $('gallery').click());
  $('camera').addEventListener('change', pickedPicture);
  $('gallery').addEventListener('change', pickedPicture);
  $('sample').addEventListener('click', useSample);

  $('read').addEventListener('click', read);
  $('stop').addEventListener('click', stop);
  $('copy-reading').addEventListener('click', () => copy($('reading').value, $('copy-reading')));
  $('copy-facts').addEventListener('click', () => copy($('facts').textContent, $('copy-facts')));
  $('copy-device').addEventListener('click', () => copy($('device').textContent, $('copy-device')));

  $('download').addEventListener('click', startDownload);
  $('pause').addEventListener('click', () => state.download?.job.stop());
  $('remove').addEventListener('click', removeModel);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.installOffer = event;
    $('install').hidden = false;
  });
  $('install').addEventListener('click', async () => {
    const offer = state.installOffer;
    state.installOffer = null;
    $('install').hidden = true;
    await offer?.prompt();
  });
}

async function start() {
  wire();
  await checkDevice();
  await refreshModel();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    // The first visit ends with the keeper taking charge of this page. What the app says about use with no
    // internet is looked up again then.
    navigator.serviceWorker.addEventListener('controllerchange', () => renderDevice());
    navigator.serviceWorker.register('./sw.js')
      .catch((error) => console.warn('The app could not be kept for use with no internet.', error));
  }
}

start();
