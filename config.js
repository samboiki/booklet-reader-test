// The fixed facts of the reader app, in one place.

export const APP_VERSION = '0.1.0';
export const LIBRARY = 'LiteRT-LM.js 0.20.1';

// Gemma 4 E2B in the form Google makes for the graphics chip of a browser (WebGPU).
// The address names one exact revision of the file, so a download that was paused
// can never carry on with a different file than the one it started with.
export const MODEL = Object.freeze({
  label: 'Gemma 4 E2B',
  file: 'gemma-4-E2B-it-gpu.litertlm',
  bytes: 2_340_870_772,
  url: 'https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/'
    + '21e64a36ab9a90a19e4619e64f77a6fc786dad7a/gemma-4-E2B-it-gpu.litertlm',
});

// How the download looks after itself on a poor connection.
export const DOWNLOAD = Object.freeze({
  stallSeconds: 45,                                  // no byte for this long: that connection is given up
  waitSeconds: Object.freeze([2, 5, 10, 20, 30, 60]), // the wait before each new try; the last one is used from then on
  giveUpAfter: 10,                                   // tries in a row that brought nothing, before the user is asked
});

export const CONTEXT_TOKENS = 4096;     // room for one picture, the question and the answer
export const MAX_OUTPUT_TOKENS = 1024;  // the longest reading of one piece
export const PIECE_MAX_SIDE = 2048;     // pixels; more than the model uses at its highest detail

// "Picture detail" is the most tokens the model may spend on one picture.
// 0 leaves the choice to the model file.
export const DETAILS = Object.freeze([
  Object.freeze({value: 0, label: 'Normal'}),
  Object.freeze({value: 560, label: 'High'}),
  Object.freeze({value: 1120, label: 'Highest'}),
]);

export const PIECES = Object.freeze([1, 2, 3, 4]);

export const PROMPT = 'Transcribe the handwriting in this picture. '
  + 'Write each line of the picture on its own line, exactly as it is written: '
  + 'the same words, numbers, dates and punctuation. '
  + 'Do not correct, translate, explain or add anything. '
  + 'Where you cannot read something, write [?].';
