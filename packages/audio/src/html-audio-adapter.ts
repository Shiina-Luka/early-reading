import type { AudioEvent, AudioPort, Unsubscribe } from './port';

type AudioElementFactory = () => HTMLAudioElement;

/**
 * 单实例 HTMLAudioElement 适配器。
 *
 * 原版换源后立即设 currentTime；Chromium 在元数据未到时会忽略或让 seek 竞争。
 * 这里把未就绪的 seek 记成 pending，在 loadedmetadata 到达时落地并 resolve；play()
 * 也会等 pending seek 完成。重复设置目标时只保留最新目标，旧的等待者被唤醒后由
 * controller 的代次号丢弃，旧加载/旧请求不会重启音频。
 */
export class HtmlAudioAdapter implements AudioPort {
  private readonly audio: HTMLAudioElement;
  private sourceKey: string | null = null;
  private pendingSeek: number | null = null;
  private seekWaiters: Array<() => void> = [];

  constructor(factory: AudioElementFactory = () => new Audio()) {
    this.audio = factory();
    this.audio.preload = 'auto';
    this.audio.addEventListener('loadedmetadata', this.flushPendingSeek);
    this.audio.addEventListener('durationchange', this.flushPendingSeek);
    this.audio.addEventListener('canplay', this.flushPendingSeek);
    this.audio.addEventListener('error', this.handleMediaError);
  }

  get currentTime(): number {
    return this.audio.currentTime;
  }

  get playbackRate(): number {
    return this.audio.playbackRate;
  }

  get currentSourceKey(): string | null {
    return this.sourceKey;
  }

  isPaused(): boolean {
    return this.audio.paused;
  }

  load(sourceKey: string, url: string): void {
    if (this.sourceKey === sourceKey) return;
    this.sourceKey = sourceKey;
    // 旧源等待者只用于唤醒旧请求；controller 的 request id 已过期，不会调用 play。
    this.pendingSeek = null;
    this.resolveSeekWaiters();
    this.audio.src = url;
    this.audio.load();
  }

  seek(seconds: number): Promise<void> {
    if (this.audio.readyState >= 1) {
      try {
        this.audio.currentTime = seconds;
        this.pendingSeek = null;
        this.resolveSeekWaiters();
        return Promise.resolve();
      } catch {
        // 个别时刻（如刚切源）仍不接受定位：退回 pending 等待下一次 loadedmetadata。
        // 注意：readyState 仍可能 >= 1，不能因此误唤醒调用方。
      }
    }
    this.pendingSeek = seconds;
    return new Promise<void>((resolve) => {
      this.seekWaiters.push(resolve);
    });
  }

  async play(): Promise<void> {
    if (this.pendingSeek !== null) {
      await new Promise<void>((resolve) => {
        this.seekWaiters.push(resolve);
      });
    }
    await this.audio.play();
  }

  pause(): void {
    this.audio.pause();
  }

  on(event: AudioEvent, listener: () => void): Unsubscribe {
    this.audio.addEventListener(event, listener);
    return () => this.audio.removeEventListener(event, listener);
  }

  private readonly flushPendingSeek = (): void => {
    if (this.pendingSeek === null || this.audio.readyState < 1) return;
    const target = this.pendingSeek;
    this.pendingSeek = null;
    try {
      this.audio.currentTime = target;
    } catch {
      // 若该浏览器此刻仍拒绝定位，下次 canplay/durationchange 会再次尝试已保存目标。
      if (this.pendingSeek === null) this.pendingSeek = target;
      return;
    }
    this.resolveSeekWaiters();
  };

  private readonly handleMediaError = (): void => {
    // 加载失败时不永远挂住请求：唤醒等待者，随后 play() 的 Promise 会拒绝并走原版提示。
    if (this.pendingSeek !== null) this.pendingSeek = null;
    this.resolveSeekWaiters();
  };

  private resolveSeekWaiters(): void {
    if (!this.seekWaiters.length) return;
    const waiters = this.seekWaiters;
    this.seekWaiters = [];
    waiters.forEach((resolve) => resolve());
  }
}
