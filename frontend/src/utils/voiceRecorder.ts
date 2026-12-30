export const TARGET_SAMPLE_RATE = 16000;
export const DEFAULT_MAX_RECORDING_MS = 60_000;

export interface WavRecordingResult {
  dataUrl: string;
  durationMs: number;
  byteLength: number;
}

export interface WavRecordingOptions {
  maxDurationMs?: number;
  onAutoStop?: () => void;
}

export interface WavRecordingSession {
  stop: () => Promise<WavRecordingResult>;
  cancel: () => void;
}

export interface SpeechRecognitionResultAlternativeLike {
  readonly transcript: string;
  readonly confidence?: number;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultAlternativeLike | undefined;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
  readonly message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type AudioContextConstructor = typeof AudioContext;

export interface BrowserSpeechOptions {
  language?: string;
  interimResults?: boolean;
  onStart?: () => void;
  onResult: (transcript: string, isFinal: boolean) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}

export interface BrowserSpeechSession {
  stop: () => void;
  cancel: () => void;
}

function readWindowProp(name: string): unknown {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return Reflect.get(window, name);
}

function getAudioContextConstructor(): AudioContextConstructor | null {
  const std = readWindowProp('AudioContext');
  if (typeof std === 'function') {
    return std as AudioContextConstructor;
  }
  const webkit = readWindowProp('webkitAudioContext');
  if (typeof webkit === 'function') {
    return webkit as AudioContextConstructor;
  }
  return null;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  const std = readWindowProp('SpeechRecognition');
  if (typeof std === 'function') {
    return std as SpeechRecognitionConstructor;
  }
  const webkit = readWindowProp('webkitSpeechRecognition');
  if (typeof webkit === 'function') {
    return webkit as SpeechRecognitionConstructor;
  }
  return null;
}

function isAppleWebKitBrowser(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/i.test(ua)) {
    return true;
  }
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) {
    return true;
  }
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua);
}

export function isSecureVoiceContext(): boolean {
  return typeof window !== 'undefined' && Boolean(window.isSecureContext);
}

export function hasMediaRecorderSupport(): boolean {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    return false;
  }
  if (typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return false;
  }
  return getAudioContextConstructor() !== null;
}

export function hasBrowserSpeechSupport(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

function mergeFloat32Chunks(chunks: readonly Float32Array[], totalLength: number): Float32Array {
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function resampleLinear(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
): Float32Array {
  if (samples.length === 0) {
    return new Float32Array(0);
  }
  if (!Number.isFinite(sourceRate) || sourceRate <= 0 || Math.abs(sourceRate - targetRate) < 1) {
    return samples;
  }
  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const output = new Float32Array(outputLength);
  const maxIdx = samples.length - 1;
  for (let i = 0; i < outputLength; i += 1) {
    const srcPos = i * ratio;
    const leftIdx = Math.floor(srcPos);
    const rightIdx = leftIdx < maxIdx ? leftIdx + 1 : maxIdx;
    const frac = srcPos - leftIdx;
    const leftVal = samples[leftIdx] ?? 0;
    const rightVal = samples[rightIdx] ?? leftVal;
    output[i] = leftVal + (rightVal - leftVal) * frac;
  }
  return output;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function encodeWav16BitMono(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i] ?? 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function mapMediaError(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return '麦克风权限被拒绝，请在浏览器设置中允许访问麦克风';
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return '未检测到可用的麦克风设备';
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return '麦克风正被其他应用占用，请关闭后重试';
    }
    if (err.name === 'SecurityError') {
      return '需在 HTTPS 或本机 localhost 使用麦克风';
    }
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return '无法启动麦克风录音，请重试';
}

export async function startWavRecording(
  options: WavRecordingOptions = {},
): Promise<WavRecordingSession> {
  if (!isSecureVoiceContext()) {
    throw new Error('需在 HTTPS 或本机 localhost 使用麦克风');
  }
  if (!hasMediaRecorderSupport()) {
    throw new Error('当前浏览器不支持麦克风录音');
  }
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) {
    throw new Error('当前浏览器不支持音频采集');
  }

  const maxDurationMs = options.maxDurationMs ?? DEFAULT_MAX_RECORDING_MS;
  let stream: MediaStream | null = null;
  let audioContext: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let zeroGainNode: GainNode | null = null;
  let autoStopTimer: number | null = null;
  let cleaned = false;
  let cancelled = false;
  let frozen = false;
  let sourceSampleRate = TARGET_SAMPLE_RATE;
  let frozenDurationMs = 0;
  let cachedResult: Promise<WavRecordingResult> | null = null;

  const chunks: Float32Array[] = [];
  let totalSamples = 0;
  let startedAt = Date.now();

  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    if (autoStopTimer !== null) {
      window.clearTimeout(autoStopTimer);
      autoStopTimer = null;
    }
    if (processorNode) {
      processorNode.onaudioprocess = null;
      try {
        processorNode.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
      processorNode = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
      sourceNode = null;
    }
    if (zeroGainNode) {
      try {
        zeroGainNode.disconnect();
      } catch {
        // Ignore already disconnected node.
      }
      zeroGainNode = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during teardown.
        }
      }
      stream = null;
    }
    if (audioContext) {
      const ctx = audioContext;
      audioContext = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => undefined);
      }
    }
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1,
      },
    });
    audioContext = new AudioCtx();
    if (audioContext.state === 'suspended') {
      await audioContext.resume();
    }
    sourceSampleRate = audioContext.sampleRate;
    sourceNode = audioContext.createMediaStreamSource(stream);
    processorNode = audioContext.createScriptProcessor(4096, 1, 1);
    zeroGainNode = audioContext.createGain();
    zeroGainNode.gain.value = 0;

    processorNode.onaudioprocess = (event: AudioProcessingEvent): void => {
      if (frozen || cancelled || cleaned) {
        return;
      }
      const channelData = event.inputBuffer.getChannelData(0);
      if (channelData.length === 0) {
        return;
      }
      const copy = new Float32Array(channelData.length);
      copy.set(channelData);
      chunks.push(copy);
      totalSamples += copy.length;
    };

    sourceNode.connect(processorNode);
    processorNode.connect(zeroGainNode);
    zeroGainNode.connect(audioContext.destination);
    startedAt = Date.now();
  } catch (err: unknown) {
    cleanup();
    throw new Error(mapMediaError(err));
  }

  const freezeRecording = (): void => {
    if (frozen) {
      return;
    }
    frozen = true;
    frozenDurationMs = Math.max(0, Date.now() - startedAt);
    cleanup();
  };

  if (Number.isFinite(maxDurationMs) && maxDurationMs > 0) {
    autoStopTimer = window.setTimeout(() => {
      if (frozen || cancelled) {
        return;
      }
      freezeRecording();
      options.onAutoStop?.();
    }, maxDurationMs);
  }

  const stop = (): Promise<WavRecordingResult> => {
    if (cachedResult) {
      return cachedResult;
    }
    cachedResult = Promise.resolve().then((): WavRecordingResult => {
      if (cancelled) {
        return {
          dataUrl: '',
          durationMs: 0,
          byteLength: 0,
        };
      }
      freezeRecording();
      const merged = mergeFloat32Chunks(chunks, totalSamples);
      chunks.length = 0;
      totalSamples = 0;
      const resampled = resampleLinear(merged, sourceSampleRate, TARGET_SAMPLE_RATE);
      const wavBytes = encodeWav16BitMono(resampled, TARGET_SAMPLE_RATE);
      const dataUrl = `data:audio/wav;base64,${bytesToBase64(wavBytes)}`;
      return {
        dataUrl,
        durationMs: frozenDurationMs,
        byteLength: wavBytes.byteLength,
      };
    });
    return cachedResult;
  };

  const cancel = (): void => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    frozen = true;
    chunks.length = 0;
    totalSamples = 0;
    cleanup();
  };

  return { stop, cancel };
}

function mapSpeechErrorCode(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风或语音听写权限被拒绝';
    case 'no-speech':
      return '未检测到语音输入，请重试';
    case 'audio-capture':
      return '未检测到可用的麦克风设备';
    case 'network':
      return '浏览器语音听写网络异常，可配置 API 使用云端转写';
    case 'language-not-supported':
      return '当前浏览器不支持所选听写语言';
    default:
      return '语音听写失败，请重试';
  }
}

export function startBrowserSpeechRecognition(
  options: BrowserSpeechOptions,
): BrowserSpeechSession {
  if (!isSecureVoiceContext()) {
    throw new Error('需在 HTTPS 或本机 localhost 使用麦克风');
  }
  const Ctor = getSpeechRecognitionConstructor();
  if (!Ctor) {
    throw new Error('当前浏览器不支持原生语音听写');
  }

  const recognition = new Ctor();
  recognition.lang = options.language?.trim() || 'zh-CN';
  recognition.continuous = !isAppleWebKitBrowser();
  recognition.interimResults = options.interimResults ?? true;
  recognition.maxAlternatives = 1;

  let finalText = '';
  let cancelled = false;
  let ended = false;

  recognition.onstart = (): void => {
    if (!cancelled) {
      options.onStart?.();
    }
  };

  recognition.onresult = (event: SpeechRecognitionEventLike): void => {
    if (cancelled) {
      return;
    }
    let interimText = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (!result) {
        continue;
      }
      const alt = result[0];
      const piece = alt?.transcript ?? '';
      if (!piece) {
        continue;
      }
      if (result.isFinal) {
        finalText += piece;
      } else {
        interimText += piece;
      }
    }
    const combined = `${finalText}${interimText}`.trim();
    if (combined) {
      options.onResult(combined, interimText.length === 0 && finalText.length > 0);
    }
  };

  recognition.onerror = (event: SpeechRecognitionErrorEventLike): void => {
    if (cancelled || event.error === 'aborted') {
      return;
    }
    options.onError?.(mapSpeechErrorCode(event.error));
  };

  recognition.onend = (): void => {
    if (ended) {
      return;
    }
    ended = true;
    if (!cancelled) {
      options.onEnd?.();
    }
  };

  try {
    recognition.start();
  } catch (err: unknown) {
    throw new Error(mapMediaError(err));
  }

  return {
    stop: (): void => {
      if (ended) {
        return;
      }
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors if already ended.
      }
    },
    cancel: (): void => {
      cancelled = true;
      ended = true;
      try {
        recognition.abort();
      } catch {
        // Ignore abort errors during cleanup.
      }
    },
  };
}

const ASCII_WORD_END_RE = /[A-Za-z0-9.,;:!?)]$/;
const ASCII_WORD_START_RE = /^[A-Za-z0-9]/;
const NO_SPACE_AFTER_RE = /[\s\n([{（【“‘]$/;
const NO_SPACE_BEFORE_RE = /^[\s\n.,;:!?，。！？；：、)\]}）】”’]/;

export function insertTextAtCursor(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  currentValue: string,
  inserted: string,
): { nextValue: string; nextCursor: number } {
  const clean = inserted.trim();
  const rawStart =
    el && typeof el.selectionStart === 'number' ? el.selectionStart : currentValue.length;
  const rawEnd =
    el && typeof el.selectionEnd === 'number' ? el.selectionEnd : rawStart;
  const start = Math.max(0, Math.min(currentValue.length, rawStart));
  const end = Math.max(start, Math.min(currentValue.length, rawEnd));

  if (!clean) {
    return { nextValue: currentValue, nextCursor: end };
  }

  const before = currentValue.slice(0, start);
  const after = currentValue.slice(end);
  const needLeadSpace =
    before.length > 0 &&
    !NO_SPACE_AFTER_RE.test(before) &&
    ASCII_WORD_END_RE.test(before) &&
    ASCII_WORD_START_RE.test(clean);
  const needTrailSpace =
    after.length > 0 &&
    !NO_SPACE_BEFORE_RE.test(after) &&
    ASCII_WORD_END_RE.test(clean) &&
    ASCII_WORD_START_RE.test(after);

  const lead = needLeadSpace ? ' ' : '';
  const trail = needTrailSpace ? ' ' : '';
  const nextValue = `${before}${lead}${clean}${trail}${after}`;
  const nextCursor = before.length + lead.length + clean.length;

  return { nextValue, nextCursor };
}
