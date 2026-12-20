import type { BootstrapPayload, PlayMode, ReadingState } from '@early-reading/core';

export interface TestSnapshot {
  state: ReadingState;
  playMode: PlayMode;
  playing: boolean;
  audio: {
    currentTime: number;
    isPaused: boolean;
    playbackRate: number;
    sourceKey: string | null;
  };
  loop: {
    active: boolean;
    index: number;
    played: number;
    waitFor: number | null;
    length: number;
    word: string | null;
  };
  hasGapTimer: boolean;
  hasLoopRaf: boolean;
}

declare global {
  interface Window {
    earlyReading: {
      getBootstrap(): Promise<BootstrapPayload>;
      toggleFullscreen(): Promise<boolean>;
    };
    __earlyReadingTest?: {
      snapshot(): TestSnapshot;
      seekAudio(seconds: number): Promise<void>;
    };
  }
}
