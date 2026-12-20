import test from 'node:test';
import assert from 'node:assert/strict';
import { HtmlAudioAdapter } from '@early-reading/audio';

class FakeAudio extends EventTarget {
  preload = '';
  src = '';
  readyState = 0;
  playbackRate = 1;
  paused = true;
  currentTimeValue = 0;
  loadCalls = 0;
  pauseCalls = 0;
  playCalls = 0;
  throwOnSet = false;
  playError: Error | null = null;

  get currentTime(): number {
    return this.currentTimeValue;
  }

  set currentTime(value: number) {
    if (this.throwOnSet) throw new Error('seek not accepted yet');
    this.currentTimeValue = value;
  }

  load(): void {
    this.loadCalls++;
  }

  play(): Promise<void> {
    this.playCalls++;
    if (this.playError) return Promise.reject(this.playError);
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }

  pause(): void {
    this.pauseCalls++;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }

  ready(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('loadedmetadata'));
    this.dispatchEvent(new Event('durationchange'));
    this.dispatchEvent(new Event('canplay'));
  }
}

function fixture(): { fake: FakeAudio; adapter: HtmlAudioAdapter } {
  const fake = new FakeAudio();
  const adapter = new HtmlAudioAdapter(() => fake as unknown as HTMLAudioElement);
  return { fake, adapter };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('A-01 adapter：只建一个 audio、preload=auto，同一 sourceKey 不重载', () => {
  let created = 0;
  const fake = new FakeAudio();
  const adapter = new HtmlAudioAdapter(() => {
    created++;
    return fake as unknown as HTMLAudioElement;
  });
  assert.equal(created, 1);
  assert.equal(fake.preload, 'auto');
  assert.equal(adapter.currentSourceKey, null);
  adapter.load('1', 'early-reading://pack/grade9-vol1/audio/unit1.mp3');
  assert.equal(fake.loadCalls, 1);
  assert.equal(fake.src, 'early-reading://pack/grade9-vol1/audio/unit1.mp3');
  assert.equal(adapter.currentSourceKey, '1');
  adapter.load('1', 'ignored');
  assert.equal(fake.loadCalls, 1);
  assert.equal(fake.src, 'early-reading://pack/grade9-vol1/audio/unit1.mp3');
  adapter.load('2', 'b.mp3');
  assert.equal(fake.loadCalls, 2);
  assert.equal(fake.src, 'b.mp3');
  assert.equal(created, 1);
});

test('A-03/A-08 adapter：元数据未到先记 pending，seek+play 都等目标落地', async () => {
  const { fake, adapter } = fixture();
  adapter.load('1', 'u1.mp3');
  let seekDone = false;
  let playDone = false;
  const seeking = adapter.seek(17.24).then(() => {
    seekDone = true;
  });
  const playing = adapter.play().then(() => {
    playDone = true;
  });
  await tick();
  assert.equal(seekDone, false);
  assert.equal(playDone, false);
  assert.equal(fake.playCalls, 0);
  assert.equal(fake.currentTime, 0);
  fake.ready();
  await seeking;
  await playing;
  assert.equal(fake.currentTime, 17.24);
  assert.equal(fake.playCalls, 1);
  assert.equal(fake.paused, false);
  assert.equal(seekDone, true);
  assert.equal(playDone, true);
});

test('A-03 adapter：元数据已到可直接定位并 play，不留下 pending', async () => {
  const { fake, adapter } = fixture();
  adapter.load('1', 'u1.mp3');
  fake.ready();
  await adapter.seek(12.6);
  assert.equal(fake.currentTime, 12.6);
  await adapter.play();
  assert.equal(fake.playCalls, 1);
  assert.equal(adapter.isPaused(), false);
  fake.playbackRate = 1.25;
  assert.equal(adapter.playbackRate, 1.25);
  assert.equal(adapter.currentTime, 12.6);
});

test('L-06 adapter 边界：赋值抛错不能误唤醒，等待下次元数据再落地', async () => {
  const { fake, adapter } = fixture();
  adapter.load('1', 'u1.mp3');
  fake.readyState = 1;
  fake.throwOnSet = true;
  let done = false;
  const seeking = adapter.seek(4.2).then(() => {
    done = true;
  });
  await tick();
  assert.equal(done, false, '旧实现在这里错误 resolve；修正后保持等待');
  assert.equal(fake.currentTime, 0);
  fake.throwOnSet = false;
  fake.dispatchEvent(new Event('canplay'));
  await seeking;
  assert.equal(done, true);
  assert.equal(fake.currentTime, 4.2);
});

test('L-06 adapter：flush 时仍拒绝定位则保留目标，不丢等待者，下一次事件重试', async () => {
  const { fake, adapter } = fixture();
  adapter.load('1', 'u1.mp3');
  let done = false;
  const seeking = adapter.seek(6.5).then(() => {
    done = true;
  });
  fake.throwOnSet = true;
  fake.ready();
  await tick();
  assert.equal(done, false);
  assert.equal(fake.currentTime, 0);
  fake.throwOnSet = false;
  fake.dispatchEvent(new Event('canplay'));
  await seeking;
  assert.equal(done, true);
  assert.equal(fake.currentTime, 6.5);
});

test('A-01/L-11 adapter：换源唤醒旧等待者、清 pending；新源 play 不读旧目标', async () => {
  const { fake, adapter } = fixture();
  adapter.load('1', 'u1.mp3');
  let oldDone = false;
  const oldSeek = adapter.seek(8).then(() => {
    oldDone = true;
  });
  await tick();
  adapter.load('2', 'u2.mp3');
  await oldSeek;
  assert.equal(oldDone, true);
  assert.equal(fake.src, 'u2.mp3');
  fake.ready();
  assert.equal(fake.currentTime, 0);
  await adapter.play();
  assert.equal(fake.playCalls, 1);
});

test('A-11 adapter：媒体 error 唤醒 seek 等待者，不挂死；play 仍由 audio 决定拒绝/成功', async () => {
  const { fake, adapter } = fixture();
  adapter.load('1', 'u1.mp3');
  let done = false;
  const seeking = adapter.seek(3).then(() => {
    done = true;
  });
  fake.dispatchEvent(new Event('error'));
  await seeking;
  assert.equal(done, true);
  fake.readyState = 1;
  await adapter.play();
  assert.equal(fake.playCalls, 1);
});

test('A-11 adapter：play rejection 原样传播，不伪装成功', async () => {
  const { fake, adapter } = fixture();
  fake.playError = new Error('blocked by policy');
  await assert.rejects(adapter.play(), /blocked by policy/);
  assert.equal(fake.playCalls, 1);
});

test('A-01/D-07 adapter：事件映射与取消订阅，pause 透传', () => {
  const { fake, adapter } = fixture();
  const seen: string[] = [];
  const offs = [
    adapter.on('timeupdate', () => seen.push('timeupdate')),
    adapter.on('play', () => seen.push('play')),
    adapter.on('pause', () => seen.push('pause')),
    adapter.on('ended', () => seen.push('ended')),
  ];
  fake.dispatchEvent(new Event('timeupdate'));
  void fake.play();
  fake.pause();
  fake.dispatchEvent(new Event('ended'));
  assert.deepEqual(seen, ['timeupdate', 'play', 'pause', 'ended']);
  offs.forEach((off) => off());
  fake.dispatchEvent(new Event('play'));
  assert.deepEqual(seen, ['timeupdate', 'play', 'pause', 'ended']);
  assert.equal(adapter.isPaused(), true);
});
