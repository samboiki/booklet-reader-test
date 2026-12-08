// The rules of the reader app that need no browser. `node --test` checks every one of them.

export const BAND_OVERLAP = 0.12;   // the share of a band's height that the next band repeats

/**
 * Cut a picture into bands across its full width, from top to bottom.
 * Neighbouring bands overlap, so a line of writing that one cut goes through
 * is whole in the band next to it.
 */
export function cutIntoBands(width, height, bands, overlap = BAND_OVERLAP) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`a picture needs a whole, positive width and height, got ${width} x ${height}`);
  }
  if (!Number.isInteger(bands) || bands < 1) {
    throw new RangeError(`the number of pieces must be 1 or more, got ${bands}`);
  }
  if (!(overlap >= 0 && overlap < 1)) {
    throw new RangeError(`the overlap must be a share from 0 up to (not including) 1, got ${overlap}`);
  }
  let count = Math.min(bands, height);
  let bandHeight = height;
  // A picture only a few rows high cannot be cut into that many different pieces. Fewer are cut then:
  // the same piece twice would be read twice.
  for (; count > 1; count -= 1) {
    bandHeight = Math.min(height, Math.ceil(height / (count - (count - 1) * overlap)));
    if (height - bandHeight >= count - 1) break;   // room for every piece to start on a row of its own
  }
  if (count === 1) return [{x: 0, y: 0, width, height}];
  const step = (height - bandHeight) / (count - 1);
  return Array.from({length: count}, (_, index) => (
    {x: 0, y: Math.round(index * step), width, height: bandHeight}
  ));
}

/** The size of a picture once its longer side is at most maxSide. A picture is never enlarged. */
export function fitInside(width, height, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Decide what a server's answer to "send the file from byte `have` on" means.
 * Returns {restart: false} when the body carries on at byte `have`, and {restart: true}
 * when the server sent the whole file from its first byte. Throws when the answer must
 * not be written to the device, above all when it belongs to a different file.
 */
export function checkDownloadAnswer({status, contentRange, contentLength}, have, total) {
  if (status === 206) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((contentRange ?? '').trim());
    if (!match) {
      throw new Error('The server sent a part of the file without saying which part it is.');
    }
    const start = Number(match[1]);
    const size = Number(match[3]);
    if (size !== total) {
      throw new Error(`The file on the server is ${size} bytes, but this app expects ${total} bytes.`);
    }
    if (start !== have) {
      throw new Error(`The server sent the file from byte ${start}, but this app asked for byte ${have}.`);
    }
    return {restart: false};
  }
  if (status === 200) {
    // A whole answer must say how big it is. Without that, a page that is not the model (the sign-in page of
    // a Wi-Fi network, for example) could be written as the start of the file and later be completed to
    // exactly the right size.
    if (contentLength == null || String(contentLength).trim() === '') {
      throw new Error('The server did not say how big the file is, so it cannot be checked. Try again on another network.');
    }
    if (Number(contentLength) !== total) {
      throw new Error(`The file on the server is ${contentLength} bytes, but this app expects ${total} bytes.`);
    }
    return {restart: have > 0};
  }
  // A busy or overloaded server (408, 429, 5xx) may answer properly a little later; other errors will not change.
  throw Object.assign(new Error(`The server answered with error ${status}.`),
    {temporary: status === 408 || status === 429 || status >= 500});
}

/**
 * Is this failure of a download one that the connection may get over by itself?
 * A lost line (the browser reports it as a TypeError), a line that went silent and a busy server are.
 * A full disk, a wrong file or a stop by the user are not.
 */
export function worthAnotherTry(error) {
  return error?.name === 'TypeError' || error?.name === 'TimeoutError' || error?.temporary === true;
}

/** How many seconds to wait before the next try, after `failures` tries in a row that brought nothing. */
export function waitBeforeTry(failures, waits) {
  return waits[Math.min(failures, waits.length) - 1];
}

/** How far a download is, how fast it goes and how long it still needs. */
export function downloadProgress(have, total, bytesThisRun, millisecondsThisRun) {
  const bytesPerSecond = millisecondsThisRun > 0 ? bytesThisRun / (millisecondsThisRun / 1000) : 0;
  return {
    share: total > 0 ? Math.min(1, have / total) : 0,
    bytesPerSecond,
    secondsLeft: bytesPerSecond > 0 ? Math.max(0, total - have) / bytesPerSecond : null,
  };
}

/**
 * Was the answer cut off before the model had finished?
 * The library says 'max_tokens' only when the whole conversation is full. An answer that reaches its own
 * length limit ends with 'stop', exactly like a finished one, so the count of answer tokens has to decide.
 */
export function wasCutShort(finishReason, answerTokens, limit) {
  return finishReason === 'max_tokens' || (Number.isFinite(answerTokens) && answerTokens >= limit);
}

/** The text of one piece of the model's answer. The library sends it as plain text or as a list of parts. */
export function answerText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part?.type === 'text').map((part) => part.text).join('');
}

/** A failure in plain words. Returns null when the user stopped the work themselves. */
export function explainProblem(error) {
  const name = error?.name ?? '';
  // A file of the app that fails to load arrives as an "event", which carries no message of its own.
  if (typeof error === 'object' && error !== null && typeof error.type === 'string' && error.message === undefined) {
    return 'A part of the app could not be loaded. Check the internet connection and try again.';
  }
  const message = String(error?.message ?? error ?? '').trim();
  if (error?.stopped || name === 'AbortError') return null;
  // A download that tried again by itself says so: pressing the button once more at once would change nothing.
  const tried = error?.tries > 1 ? ` The app tried ${error.tries} times by itself.` : '';
  if (name === 'QuotaExceededError') {
    return 'There is not enough free space on this device. Free some space and try again.';
  }
  if (name === 'NoModificationAllowedError') {
    return 'The model file is in use by another window of this app. Close the other window and try again.';
  }
  if (name === 'TimeoutError' || (name === 'TypeError' && /fetch|load failed|network/i.test(message))) {
    return `The connection was lost.${tried} Try again: a download carries on from where it stopped.`;
  }
  if (/magic number/i.test(message)) {
    return 'The model file on this device is damaged. Open Model, delete it and download it again.';
  }
  return (message || 'Something went wrong, and the browser gave no reason.') + tried;
}

/** @type {[string, number][]} */
const UNITS = [['GB', 1e9], ['MB', 1e6], ['KB', 1e3]];

/** A file size as phones show it: 1 GB is 1,000,000,000 bytes. */
export function formatBytes(bytes) {
  for (const [unit, size] of UNITS) {
    if (bytes >= size) {
      const value = bytes / size;
      return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
    }
  }
  return `${bytes} bytes`;
}

/** A length of time in words: "4.2 s", "38 s", "2 min 5 s". */
export function formatDuration(milliseconds) {
  const seconds = milliseconds / 1000;
  if (seconds < 9.95) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}
