export type AudioEvent = 'timeupdate' | 'play' | 'pause' | 'ended';
export type Unsubscribe = () => void;

/**
 * 平台无关播放口。桌面适配器是 HTMLAudioElement；未来 Android 只需替换实现。
 * load 只在逻辑 sourceKey 改变时换源；seek 返回 Promise，在可定位后落地目标时间。
 */
export interface AudioPort {
  readonly currentTime: number;
  readonly playbackRate: number;
  readonly currentSourceKey: string | null;
  load(sourceKey: string, url: string): void;
  seek(seconds: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  isPaused(): boolean;
  on(event: AudioEvent, listener: () => void): Unsubscribe;
}
