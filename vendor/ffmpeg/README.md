# Vendored: @ffmpeg/ffmpeg 0.12.15

These files are the unmodified `dist/esm/` build of
[`@ffmpeg/ffmpeg`](https://www.npmjs.com/package/@ffmpeg/ffmpeg) 0.12.15
(<https://github.com/ffmpegwasm/ffmpeg.wasm>), MIT License, Copyright (c) 2019 Jerome Wu.

They're copied into the repo because the library starts a Web Worker from `./worker.js`, and
browsers only allow that when the worker file comes from the same site as the page.

The ffmpeg engine itself (`@ffmpeg/core`, GPL-2.0-or-later) is not stored here. It's downloaded
at runtime from the URL in `config.js`.
