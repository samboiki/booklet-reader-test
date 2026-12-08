// Runs the reading model on this device, through Google's LiteRT-LM library.
import {Backend, Engine, SamplerType, loadLiteRtLm} from '@litert-lm/core';
import {CONTEXT_TOKENS, MAX_OUTPUT_TOKENS, PROMPT} from './config.js';
import {answerText, wasCutShort} from './logic.js';

// Left alone, the library fetches its runtime from a public server on the internet.
// Loading it from the app's own folder is what lets the app work with no internet.
const RUNTIME_FOLDER = new URL('./vendor/litert-lm/wasm/', import.meta.url).href;

let runtime = null;   // the loaded runtime (a promise), once per page
let started = null;   // {engine, detail} while the model is started
let answering = null; // the conversation that is answering right now
let stopAsked = false; // Stop was pressed during the reading that is going on

export function loadRuntime() {
  runtime ??= loadLiteRtLm(RUNTIME_FOLDER).catch((error) => {
    runtime = null;   // let the next try load it again
    throw error;
  });
  return runtime;
}

/** The picture detail the model was started with, or null when no model is started. */
export function startedDetail() {
  return started ? started.detail : null;
}

/**
 * Start the model, or hand back the one already started with the same picture detail.
 * `getModel` is asked for the model file only when a start is really needed.
 * @param {() => Promise<Blob>} getModel
 * @param {number} detail the most tokens for one picture; 0 leaves it to the model file
 * @returns {Promise<Engine>}
 */
export async function startEngine(getModel, detail) {
  if (started?.detail === detail) return started.engine;
  await stopEngine();
  await loadRuntime();
  const engine = await Engine.create({
    model: await getModel(),
    visionBackend: Backend.GPU,
    ...(detail ? {maxVisionTokensPerImage: detail} : {}),
    mainExecutorSettings: {maxNumTokens: CONTEXT_TOKENS, maxNumImages: 1},
    benchmarkEnabled: true,
  });
  started = {engine, detail};
  return engine;
}

export async function stopEngine() {
  const was = started;
  started = null;
  if (was) await was.engine.delete();
}

/**
 * Read the writing in one picture. `onText` gets the reading so far, as it grows.
 * Every picture gets a fresh conversation, so one piece of a page cannot colour the next.
 * @param {Engine} engine
 * @param {Blob} picture
 * @param {(textSoFar: string) => void} onText
 */
export async function readPicture(engine, picture, onText) {
  stopAsked = false;
  const conversation = await engine.createConversation({
    // Greedy: the model always takes its most likely next piece, so the same picture gives the same reading.
    // The other three values are the ones Google's own web demo sends along with greedy.
    sessionConfig: {
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      samplerParams: {type: SamplerType.GREEDY, k: 1, p: 0.95, temperature: 1},
    },
    preface: {extra_context: {enable_thinking: false}},
  });
  answering = conversation;
  try {
    // Stop may have been pressed while the conversation was being made: there was nothing to cancel then.
    if (stopAsked) throw new DOMException('The reading was stopped.', 'AbortError');
    /** @type {import('@litert-lm/core').Message} */
    const question = {role: 'user', content: [{type: 'image', data: picture}, {type: 'text', text: PROMPT}]};
    // The answer comes as a stream of pieces. It is read with a reader and not with
    // "for await", because not every browser can loop over a stream that way.
    const pieces = conversation.sendMessageStreaming(question).getReader();
    let text = '';
    let finish = null;
    let parts = 0;   // parts of the answer that carried text: at least one token each
    for (;;) {
      const {done, value: piece} = await pieces.read();
      if (done) break;
      const more = answerText(piece.content);
      if (more) parts += 1;
      text += more;
      finish = piece.finish_reason ?? finish;
      onText(text);
    }
    const speed = await speedOf(conversation);
    return {text, cutShort: wasCutShort(finish, speed?.answerTokens ?? parts, MAX_OUTPUT_TOKENS), speed};
  } finally {
    answering = null;
    await conversation.delete();
  }
}

/** Stop the reading that is going on. The reading then ends with an error. */
export function stopReading() {
  stopAsked = true;
  answering?.cancel();
}

/** @param {import('@litert-lm/core').Conversation} conversation */
async function speedOf(conversation) {
  try {
    const info = await conversation.getBenchmarkInfo();
    return {
      questionTokens: info.lastPrefillTokenCount,
      answerTokens: info.lastDecodeTokenCount,
      answerTokensPerSecond: info.lastDecodeTokensPerSecond,
      secondsToFirstToken: info.timeToFirstTokenInSecond,
    };
  } catch (error) {
    console.warn('The library gave no speed figures for this reading.', error);
    return null;
  }
}
