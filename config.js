// Defaults for whoever hosts this app. People can override the first three in the app's Settings.
// Everything in this file is public once it's on GitHub Pages, so don't put secrets here.
export default {
  // Optional download proxy (see proxy/README.md). Only needed for direct file links from sites
  // that don't let other websites read their files. TikTok links never need it.
  proxyUrl: '',

  // Optional cobalt-compatible API (https://github.com/imputnet/cobalt) for YouTube, Instagram, X, etc.
  // Run your own instance: the public cobalt.tools API doesn't allow other sites to use it.
  cobaltUrl: '',
  cobaltApiKey: '',

  // Where the ffmpeg video engine is downloaded from (about 7 MB the first time, then cached).
  ffmpegCoreBase: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm',

  // Shown as "Source code" in the footer when set, e.g. 'https://github.com/you/stickers-sound'.
  repoUrl: '',
};
