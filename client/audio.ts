import type { SoundSettings } from '../shared/game.js';

const sampleRate = 22_050;
const tau = 2 * Math.PI;
const frequency = (note: number) => 440 * 2 ** ((note - 69) / 12);

function makeQuizBgm(context: AudioContext) {
  const measure = 4;
  const chords = [
    [38, 45, 53, 57], [34, 41, 50, 53], [36, 43, 51, 55], [33, 40, 49, 55],
    [38, 45, 52, 57], [36, 43, 52, 55], [34, 41, 48, 53], [33, 40, 46, 52],
  ].map((chord) => chord.map(frequency));
  const phrase = [0, 2, 1, 3, 1, 2, 3, 2];
  const buffer = context.createBuffer(1, sampleRate * measure * chords.length, sampleRate);
  const samples = buffer.getChannelData(0);
  for (let bar = 0; bar < chords.length; bar++) {
    const notes = chords[bar];
    const length = sampleRate * measure;
    for (let frame = 0; frame < length; frame++) {
      const time = frame / sampleRate;
      const padEnvelope = Math.min(time * 1.7, (measure - time) * 1.25, 1);
      let pad = 0;
      for (const note of notes) {
        const phase = tau * note * time;
        pad += Math.sin(phase) + 0.2 * Math.sin(phase * 2);
      }
      const step = Math.floor(time * 2);
      const age = time - step / 2;
      const bellPhase = 2 * tau * notes[phrase[step]] * age;
      const bellEnvelope = Math.min(age * 80, (0.5 - age) * 20, 1) * Math.exp(-age * 6);
      const pulse = 0.055 * Math.sin(tau * notes[0] * age) * bellEnvelope * (step % 2 === 0 ? 1 : 0.45);
      samples[bar * length + frame] = 0.032 * padEnvelope * pad + pulse +
        0.044 * bellEnvelope * (Math.sin(bellPhase) + 0.22 * Math.sin(bellPhase * 2.01));
    }
  }
  return buffer;
}

function makeHeartbeat(context: AudioContext) {
  const buffer = context.createBuffer(1, Math.round(sampleRate * 1.16), sampleRate);
  const samples = buffer.getChannelData(0);
  for (const [offset, strength, pitch] of [[0, 0.75, 76], [0.21, 0.51, 62]]) {
    const start = Math.round(offset * sampleRate);
    for (let frame = 0; frame < sampleRate * 0.19; frame++) {
      const time = frame / sampleRate;
      const phase = tau * (pitch - 45 * time) * time;
      const envelope = (1 - Math.exp(-time * 105)) * Math.exp(-time * 17) * Math.min((0.19 - time) * 35, 1);
      samples[start + frame] += strength * envelope * (Math.sin(phase) + 0.18 * Math.sin(phase * 1.8));
    }
  }
  return buffer;
}

export async function decodeVenueTrack(context: BaseAudioContext, file: Blob) {
  if (file.size > 12 * 1024 * 1024) throw new Error('12 MB以下の音声ファイルを選んでください。');
  let audio: AudioBuffer;
  try {
    audio = await context.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error('音声を読み込めませんでした。MP3やWAVのファイルを選んでください。');
  }
  if (audio.duration > 600) throw new Error('10分以内の音声ファイルを選んでください。');
  return audio;
}

export class VenueAudio {
  readonly context = new AudioContext();
  private readonly bgm = this.context.createGain();
  private readonly heart = this.context.createGain();
  private readonly defaultTrack = makeQuizBgm(this.context);
  private readonly heartbeatTrack = makeHeartbeat(this.context);
  private bgmSource: AudioBufferSourceNode;
  private heartSource?: AudioBufferSourceNode;

  constructor() {
    this.bgm.gain.value = 0;
    this.heart.gain.value = 0;
    this.bgm.connect(this.context.destination);
    this.heart.connect(this.context.destination);
    this.bgmSource = this.loop(this.defaultTrack, this.bgm);
  }

  private loop(buffer: AudioBuffer, output: GainNode) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(output);
    source.start();
    return source;
  }

  setSound(settings: SoundSettings | null) {
    const now = this.context.currentTime;
    const volume = (settings?.volume ?? 0) / 100;
    const heartbeat = Boolean(settings?.heartbeat && volume > 0);
    this.bgm.gain.setTargetAtTime(settings?.bgm ? volume * (heartbeat ? 0.22 : 0.65) : 0, now, 0.04);
    this.heart.gain.setTargetAtTime(heartbeat ? volume * 0.85 : 0, now, 0.025);
    if (heartbeat && !this.heartSource) {
      this.heartSource = this.loop(this.heartbeatTrack, this.heart);
    } else if (!heartbeat && this.heartSource) {
      this.heartSource.stop(now + 0.08);
      this.heartSource = undefined;
    }
  }

  useTrack(track = this.defaultTrack) {
    this.bgmSource.stop();
    this.bgmSource = this.loop(track, this.bgm);
  }
}
