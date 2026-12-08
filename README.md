# Booklet Reader (test)

A test page. It reads a photo of a handwritten page on the device itself: the reading model runs in the
browser, and no picture leaves the device.

- Open it: https://samboiki.github.io/booklet-reader-test/
- It needs a browser that can use the graphics chip (WebGPU): Chrome on Android, or Safari on an iPad or
  iPhone with system version 26 or newer.
- The model (Gemma 4 E2B, made by Google) is downloaded once from Hugging Face, about 2.3 GB. After that the
  page works with no internet.
- The sample page in the app is made up and drawn by a computer.

This is a test, not a finished product.

The folder `vendor/` holds Google's LiteRT-LM library for the web, unchanged, under the Apache License 2.0
(see `vendor/LICENSE-Apache-2.0.txt`).
