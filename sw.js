// Keeps the app's own files on the device, so that it opens with no internet.
// The model itself is not kept here: it lives in the app's storage (see model-store.js).
importScripts('./vendor/modules.js');        // the list of Google's library files, written by tools/copy_vendor.py

const SHELL = 'reader-shell-v1';             // the app's own small files
const LIBRARY = 'reader-library-0.20.1';     // Google's library: fixed for a given version
const PATIENCE = 3000;                       // milliseconds to wait for the network before the kept copy is used
const SLOW_FOR = 30000;                      // after one unanswered request, kept copies are used at once this long

let slowUntil = 0;                           // the time until which the network counts as not answering

const SHELL_FILES = [
  './', './index.html', './app.css', './app.js', './config.js', './logic.js', './reader.js',
  './model-store.js', './download-worker.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './sample/page.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.addAll(SHELL_FILES.map((file) => new Request(file, {cache: 'reload'})));
    // The library's script files are kept at once. The page that is open now loaded them before this
    // worker existed, so without this the app could not open with no internet after a single visit.
    // The big runtime file is kept the first time it is used (see libraryFile).
    const library = await caches.open(LIBRARY);
    await library.addAll(self.LIBRARY_MODULES);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Only this app's own old stores are cleared: another app on the same address keeps its stores.
    for (const name of await caches.keys()) {
      if (name.startsWith('reader-') && name !== SHELL && name !== LIBRARY) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // Other sites (the model download) and requests for a part of a file go straight to the network.
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('range')) return;
  event.respondWith(url.pathname.includes('/vendor/') ? libraryFile(event) : appFile(event));
});

// Google's library does not change for a given version: the copy on the device is used first.
async function libraryFile(event) {
  const cache = await caches.open(LIBRARY);
  const kept = await cache.match(event.request);
  if (kept) return kept;
  const fresh = await fetch(event.request);
  if (fresh.status !== 200) return fresh;
  // The whole file is taken into memory, and both the copy to keep and the answer for the page are made from
  // those bytes. Handing the page the answer while a copy of the same stream is kept is the usual way, but a
  // browser can refuse to keep a big file that arrives as a stream: Chrome did so for everything above about
  // 10 MB on a computer with little free disk space. The 25 MB runtime was then never kept, and the app would
  // have needed the internet for every start.
  const bytes = await fresh.arrayBuffer();
  const type = fresh.headers.get('Content-Type') ?? 'application/octet-stream';
  const answer = () => new Response(bytes, {headers: {'Content-Type': type}});
  try {
    // Kept before the page gets its answer: a file the page has loaded is then a file that is on the device.
    await cache.put(event.request, answer());
  } catch (error) {
    console.warn('A library file could not be kept on this device.', event.request.url, error);
  }
  return answer();
}

// The app's own files: the newest from the network when it answers in time, the kept copy when it does not.
async function appFile(event) {
  const cache = await caches.open(SHELL);
  let saved = Promise.resolve();
  const fresh = fetch(event.request, {cache: 'no-cache'}).then((response) => {
    if (response.status === 200) saved = cache.put(event.request, response.clone());
    return response;
  });
  // Keeps this worker alive until the newest copy is stored, also when the page was given the kept copy meanwhile.
  event.waitUntil(fresh.then(() => saved).catch(() => {}));
  const kept = async () => await cache.match(event.request, {ignoreSearch: true})
    ?? (event.request.mode === 'navigate' ? await cache.match('./index.html') : undefined);
  let timer;
  // A network that is connected but dead (Wi-Fi with no internet) would leave the app waiting for minutes.
  // The app asks for its files one after another, so after the first unanswered one the rest do not wait again.
  const wait = Date.now() < slowUntil ? 0 : PATIENCE;
  const patience = new Promise((resolve) => { timer = setTimeout(resolve, wait, null); });
  try {
    const first = await Promise.race([fresh, patience]);
    if (first) return first;
    if (wait > 0) slowUntil = Date.now() + SLOW_FOR;   // only a real wait proves the network is not answering
  } catch (error) {
    const copy = await kept();
    if (copy) return copy;
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return await kept() ?? fresh;
}
