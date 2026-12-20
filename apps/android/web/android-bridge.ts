import type { BootstrapPayload } from '@early-reading/core';

interface AndroidBootstrapSource {
  vocab: BootstrapPayload['vocab'];
  pack: BootstrapPayload['pack'];
  e2e: boolean;
}

declare global {
  interface Window {
    __EARLY_READING_ANDROID_BOOTSTRAP__: AndroidBootstrapSource;
  }
}

/**
 * Capacitor/Android 的宿主桥。
 *
 * 桌面版由 Electron preload 通过 IPC 提供同一个窗口契约；Android 的数据在
 * 构建时写入 android-bootstrap.js，音频与页面同源，由 Capacitor 从 APK 的
 * assets/public 提供。业务规则和 AudioPort 均未在本层复制。
 */
const source = window.__EARLY_READING_ANDROID_BOOTSTRAP__;
if (!source) throw new Error('Android bootstrap data is missing');

const audioUrls: Record<string, string> = {};
for (const unit of source.pack.units) {
  // unit.audio 在 pack.json 中已经是 audio/unitN.mp3；这里不能再补一层 audio/。
  const relativePath = `./packs/${source.pack.id}/${unit.audio}`;
  audioUrls[String(unit.id)] = new URL(relativePath, document.baseURI).href;
}

const payload: BootstrapPayload = Object.freeze({
  vocab: source.vocab,
  pack: source.pack,
  audioUrls: Object.freeze(audioUrls),
  e2e: source.e2e,
});

Object.defineProperty(window, 'earlyReading', {
  configurable: false,
  enumerable: true,
  writable: false,
  value: Object.freeze({
    getBootstrap(): Promise<BootstrapPayload> {
      return Promise.resolve(payload);
    },
    async toggleFullscreen(): Promise<boolean> {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return false;
      }
      const root = document.documentElement;
      if (typeof root.requestFullscreen !== 'function') {
        throw new Error('Fullscreen API is unavailable in this WebView');
      }
      await root.requestFullscreen();
      return Boolean(document.fullscreenElement);
    },
  }),
});
