// Downloads the model file into this app's own storage on the device.
// It runs in a worker because only a worker may write into such a file in place,
// and writing in place is what lets a download carry on from where it stopped.
import {DOWNLOAD} from './config.js';
import {checkDownloadAnswer, waitBeforeTry, worthAnotherTry} from './logic.js';

const SAVE_EVERY = 32 * 1024 * 1024;   // bytes between forced saves to the disk
const REPORT_EVERY = 400;              // milliseconds between progress messages

let stopper = null;

self.onmessage = (event) => {
  const message = event.data;
  if (message.type === 'start' && !stopper) run(message);
  else if (message.type === 'stop') stopper?.abort();
};

async function run({url, name, bytes: total}) {
  stopper = new AbortController();
  // `have` is the count of bytes written so far. `resumes` turns false when the server can only send the whole file.
  const job = {url, file: null, total, have: 0, resumes: true};
  let outcome = null;
  try {
    const folder = await navigator.storage.getDirectory();
    const handle = await folder.getFileHandle(name, {create: true});
    job.file = await handle.createSyncAccessHandle();
    job.have = await job.file.getSize();
    if (job.have > total) {            // not the file this app expects: start clean
      await job.file.truncate(0);
      job.have = 0;
    }
    let failures = 0;                  // tries in a row that brought no new byte
    while (job.have < total) {
      const before = job.have;
      try {
        await fetchFrom(job);
        if (job.have === before) throw Object.assign(new Error('The server sent nothing.'), {temporary: true});
        failures = 0;
      } catch (error) {
        // Asking again by itself is right only for a failure that may pass, and only while the server carries on
        // from the byte it is asked for: a server that starts from zero each time would use up the user's data.
        if (stopper.signal.aborted || !job.resumes || !worthAnotherTry(error)) throw error;
        failures = job.have > before ? 1 : failures + 1;
        if (failures >= DOWNLOAD.giveUpAfter) throw Object.assign(error, {tries: failures});
        const seconds = waitBeforeTry(failures, DOWNLOAD.waitSeconds);
        self.postMessage({type: 'waiting', have: job.have, seconds});
        await pause(seconds * 1000, stopper.signal);
      }
    }
    outcome = {type: 'done'};
  } catch (error) {
    outcome = {
      type: stopper.signal.aborted ? 'stopped' : 'failed',
      name: error?.name ?? 'Error',
      message: String(error?.message ?? error),
      tries: error?.tries,
    };
  } finally {
    // The file must be closed before the page is told the outcome: until then nothing else can open it.
    let have = job.have;
    if (job.file) {
      try {
        await job.file.flush();
        have = await job.file.getSize();
      } catch (error) {
        outcome = {type: 'failed', name: error?.name ?? 'Error', message: String(error?.message ?? error)};
      }
      await job.file.close();
    }
    stopper = null;
    self.postMessage({...outcome, have});
  }
}

/** Wait, unless the user stops the download first: then the wait ends at once with an error. */
function pause(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const stopped = () => {
      clearTimeout(timer);
      reject(new DOMException('The download was stopped.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stopped);
      resolve();
    }, milliseconds);
    if (signal.aborted) stopped();
    else signal.addEventListener('abort', stopped, {once: true});
  });
}

/**
 * One connection: ask for the file from the first missing byte on and write what arrives.
 * `job.have` grows with every byte written, so after a failure it still says exactly what is on the device.
 */
async function fetchFrom(job) {
  // The line is cut when the user stops the download, and when no byte arrives for too long. A line that has
  // gone silent gives no error by itself: without this clock the download would wait for ever.
  const line = new AbortController();
  const cut = () => line.abort();
  stopper.signal.addEventListener('abort', cut, {once: true});
  if (stopper.signal.aborted) cut();
  let silent = false;
  let clock = 0;
  const expectBytes = () => {
    clock = setTimeout(() => {
      silent = true;
      line.abort();
    }, DOWNLOAD.stallSeconds * 1000);
  };
  try {
    expectBytes();
    const response = await fetch(job.url, {headers: {Range: `bytes=${job.have}-`}, signal: line.signal});
    clearTimeout(clock);
    const answer = checkDownloadAnswer({
      status: response.status,
      contentRange: response.headers.get('Content-Range'),
      contentLength: response.headers.get('Content-Length'),
    }, job.have, job.total);
    job.resumes = response.status === 206;
    if (answer.restart) {
      await job.file.truncate(0);
      job.have = 0;
    }
    const body = response.body.getReader();
    let unsaved = 0;
    let reported = 0;
    for (;;) {
      expectBytes();
      const {done, value} = await body.read();
      clearTimeout(clock);
      if (done) break;
      if (job.have + value.byteLength > job.total) throw new Error('The server sent more than the whole file.');
      let written = 0;
      while (written < value.byteLength) {
        const count = await job.file.write(value.subarray(written), {at: job.have});
        if (!(count > 0)) throw new Error('The device stopped taking in the file.');
        written += count;
        job.have += count;
      }
      unsaved += value.byteLength;
      if (unsaved >= SAVE_EVERY) {
        await job.file.flush();
        unsaved = 0;
      }
      if (performance.now() - reported >= REPORT_EVERY) {
        reported = performance.now();
        self.postMessage({type: 'progress', have: job.have});
      }
    }
  } catch (error) {
    if (silent && !stopper.signal.aborted) {
      throw new DOMException(`No data arrived for ${DOWNLOAD.stallSeconds} seconds.`, 'TimeoutError');
    }
    throw error;
  } finally {
    clearTimeout(clock);
    stopper.signal.removeEventListener('abort', cut);
  }
}
