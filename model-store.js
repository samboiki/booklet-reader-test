// Keeps the model file in this app's own storage on the device (the browser's private file system).

function storage() {
  if (!navigator.storage?.getDirectory) {
    throw new Error('This browser has no private storage for the app, so the model cannot be kept on the device.');
  }
  return navigator.storage.getDirectory();
}

/** How many bytes of the model file are on this device. */
export async function bytesOnDevice(model) {
  const folder = await storage();
  try {
    const handle = await folder.getFileHandle(model.file);
    return (await handle.getFile()).size;
  } catch (error) {
    if (error.name === 'NotFoundError') return 0;
    throw error;
  }
}

/** The complete model file, ready for the model to be started from it. */
export async function modelFile(model) {
  const folder = await storage();
  const file = await (await folder.getFileHandle(model.file)).getFile();
  if (file.size !== model.bytes) {
    throw new Error('The model is not complete on this device yet. Open Model and finish the download.');
  }
  return file;
}

export async function removeModel(model) {
  const folder = await storage();
  try {
    await folder.removeEntry(model.file);
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
}

/**
 * Start or carry on the download. `onProgress` gets the bytes on the device so far and, while the download
 * waits to try a lost connection again, the seconds until that try (otherwise null).
 * `finished` resolves when the whole file is there; after `stop()` it rejects with `stopped` set.
 */
export function download(model, onProgress) {
  const worker = new Worker(new URL('./download-worker.js', import.meta.url), {type: 'module'});
  const finished = new Promise((resolve, reject) => {
    worker.onmessage = ({data}) => {
      if (data.type === 'progress' || data.type === 'waiting') {
        onProgress(data.have, data.type === 'waiting' ? data.seconds : null);
        return;
      }
      worker.terminate();
      if (data.type === 'done') {
        resolve(data.have);
      } else {
        reject(Object.assign(new Error(data.message),
          {name: data.name, stopped: data.type === 'stopped', tries: data.tries}));
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || 'The download could not be started.'));
    };
  });
  worker.postMessage({
    type: 'start',
    url: new URL(model.url, location.href).href,
    name: model.file,
    bytes: model.bytes,
  });
  return {finished, stop: () => worker.postMessage({type: 'stop'})};
}

/**
 * How many more bytes the browser allows this app to keep, or null when it does not say.
 * This is an allowance (a share of the whole disk), not the free space of the device: a full phone can
 * still report a large number here, and the download then stops with a "not enough space" failure.
 */
export async function spaceAllowed() {
  const estimate = await navigator.storage?.estimate?.();
  if (!estimate?.quota) return null;
  return Math.max(0, estimate.quota - (estimate.usage ?? 0));
}
