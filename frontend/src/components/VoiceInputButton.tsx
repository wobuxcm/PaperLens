import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square, X } from 'lucide-react';
import { requestJson } from '../api/client';
import type { ModelConfig } from '../research/api';
import {
  DEFAULT_MAX_RECORDING_MS,
  hasBrowserSpeechSupport,
  hasMediaRecorderSupport,
  isSecureVoiceContext,
  startBrowserSpeechRecognition,
  startWavRecording,
  type BrowserSpeechSession,
  type WavRecordingSession,
} from '../utils/voiceRecorder';

export interface VoiceInputButtonProps {
  onTranscribed: (text: string) => void;
  auth?: ModelConfig | null;
  language?: string;
  contextHint?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  ariaLabel?: string;
}

type VoicePhase = 'idle' | 'recording' | 'transcribing';

interface SpeechTranscribeResponse {
  text: string;
  model: string;
}

const MIN_AUDIO_DURATION_MS = 250;
const ERROR_AUTO_HIDE_MS = 3500;

function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  onTranscribed,
  auth = null,
  language,
  contextHint,
  disabled = false,
  size = 'sm',
  className,
  ariaLabel = '语音输入',
}) => {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const wavSessionRef = useRef<WavRecordingSession | null>(null);
  const speechSessionRef = useRef<BrowserSpeechSession | null>(null);
  const activeModeRef = useRef<'wav' | 'browser' | null>(null);
  const timerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const browserTextRef = useRef('');
  const browserCancelledRef = useRef(false);
  const stoppingWavRef = useRef(false);
  const onTranscribedRef = useRef(onTranscribed);

  useEffect(() => {
    onTranscribedRef.current = onTranscribed;
  }, [onTranscribed]);

  const clearStopwatch = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const showError = useCallback((message: string): void => {
    if (!mountedRef.current) {
      return;
    }
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
    }
    setErrorMsg(message);
    errorTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setErrorMsg(null);
      }
      errorTimerRef.current = null;
    }, ERROR_AUTO_HIDE_MS);
  }, []);

  const resetActiveState = useCallback((): void => {
    clearStopwatch();
    activeModeRef.current = null;
    wavSessionRef.current = null;
    speechSessionRef.current = null;
    stoppingWavRef.current = false;
    if (mountedRef.current) {
      setElapsedSec(0);
      setPhase('idle');
    }
  }, [clearStopwatch]);

  const startStopwatch = useCallback((): void => {
    clearStopwatch();
    startedAtRef.current = Date.now();
    setElapsedSec(0);
    timerRef.current = window.setInterval(() => {
      if (mountedRef.current) {
        setElapsedSec((Date.now() - startedAtRef.current) / 1000);
      }
    }, 250);
  }, [clearStopwatch]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearStopwatch();
      if (errorTimerRef.current !== null) {
        window.clearTimeout(errorTimerRef.current);
        errorTimerRef.current = null;
      }
      if (wavSessionRef.current) {
        wavSessionRef.current.cancel();
        wavSessionRef.current = null;
      }
      if (speechSessionRef.current) {
        browserCancelledRef.current = true;
        speechSessionRef.current.cancel();
        speechSessionRef.current = null;
      }
    };
  }, [clearStopwatch]);

  const finishWavRecording = useCallback(async (): Promise<void> => {
    const session = wavSessionRef.current;
    if (!session || stoppingWavRef.current) {
      return;
    }
    stoppingWavRef.current = true;
    wavSessionRef.current = null;
    clearStopwatch();
    if (mountedRef.current) {
      setPhase('transcribing');
    }

    try {
      const result = await session.stop();
      if (result.silent) {
        showError('未采集到麦克风声音，请检查设备麦克风权限或靠近麦克风重试');
        resetActiveState();
        return;
      }
      if (!result.dataUrl || result.durationMs < MIN_AUDIO_DURATION_MS || result.byteLength <= 44) {
        showError('录音时间太短，请重试');
        resetActiveState();
        return;
      }
      if (!auth) {
        showError('请配置 API 后使用云端语音转写');
        resetActiveState();
        return;
      }
      const payload: Record<string, unknown> = {
        audio_data_url: result.dataUrl,
        ...auth,
      };
      if (language?.trim()) {
        payload.language = language.trim();
      }
      if (contextHint?.trim()) {
        payload.context_hint = contextHint.trim();
      }
      const response = await requestJson<SpeechTranscribeResponse>('/api/speech/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const text = response.text.trim();
      if (text) {
        if (mountedRef.current) {
          onTranscribedRef.current(text);
        }
      } else {
        showError('未识别到有效语音内容');
      }
    } catch (err: unknown) {
      const message = err instanceof Error && err.message.trim() ? err.message : '语音转写失败，请重试';
      showError(message);
    } finally {
      resetActiveState();
    }
  }, [auth, clearStopwatch, contextHint, language, resetActiveState, showError]);

  const handleCancel = (): void => {
    if (activeModeRef.current === 'wav' && wavSessionRef.current) {
      wavSessionRef.current.cancel();
    }
    if (activeModeRef.current === 'browser' && speechSessionRef.current) {
      browserCancelledRef.current = true;
      speechSessionRef.current.cancel();
    }
    browserTextRef.current = '';
    resetActiveState();
  };

  const handleStartBrowserSpeech = (): void => {
    browserCancelledRef.current = false;
    browserTextRef.current = '';
    try {
      const session = startBrowserSpeechRecognition({
        language: language?.trim() || 'zh-CN',
        onStart: () => {
          if (mountedRef.current) {
            activeModeRef.current = 'browser';
            setPhase('recording');
            startStopwatch();
          }
        },
        onResult: (transcript) => {
          browserTextRef.current = transcript;
        },
        onError: (message) => {
          showError(message);
        },
        onEnd: () => {
          const text = browserTextRef.current.trim();
          const wasCancelled = browserCancelledRef.current;
          browserTextRef.current = '';
          resetActiveState();
          if (!wasCancelled && text && mountedRef.current) {
            onTranscribedRef.current(text);
          }
        },
      });
      speechSessionRef.current = session;
      activeModeRef.current = 'browser';
      setPhase('recording');
      startStopwatch();
    } catch (err: unknown) {
      const message = err instanceof Error && err.message.trim() ? err.message : '无法启动浏览器语音听写';
      showError(message);
      resetActiveState();
    }
  };

  const handleMainClick = async (): Promise<void> => {
    if (disabled || phase === 'transcribing') {
      return;
    }

    if (phase === 'recording') {
      if (activeModeRef.current === 'wav') {
        await finishWavRecording();
        return;
      }
      if (activeModeRef.current === 'browser' && speechSessionRef.current) {
        speechSessionRef.current.stop();
        return;
      }
      resetActiveState();
      return;
    }

    setErrorMsg(null);

    if (!isSecureVoiceContext()) {
      showError('需在 HTTPS 或本机 localhost 使用麦克风');
      return;
    }

    if (auth) {
      if (hasMediaRecorderSupport()) {
        try {
          const session = await startWavRecording({
            maxDurationMs: DEFAULT_MAX_RECORDING_MS,
            onAutoStop: () => {
              void finishWavRecording();
            },
          });
          if (!mountedRef.current) {
            session.cancel();
            return;
          }
          wavSessionRef.current = session;
          activeModeRef.current = 'wav';
          stoppingWavRef.current = false;
          setPhase('recording');
          startStopwatch();
        } catch (err: unknown) {
          const message = err instanceof Error && err.message.trim() ? err.message : '无法启动麦克风录音';
          showError(message);
          resetActiveState();
        }
        return;
      }
      if (hasBrowserSpeechSupport()) {
        handleStartBrowserSpeech();
        return;
      }
      showError('当前浏览器不支持麦克风录音');
      return;
    }

    if (hasBrowserSpeechSupport()) {
      handleStartBrowserSpeech();
      return;
    }

    showError('请配置 API 后使用云端语音转写');
  };

  const iconSize = size === 'sm' ? 14 : 16;
  const stopIconSize = size === 'sm' ? 11 : 12;
  const cancelIconSize = size === 'sm' ? 12 : 14;

  const buttonTitle =
    phase === 'recording'
      ? '点击停止并转写'
      : phase === 'transcribing'
        ? '转写中…'
        : auth
          ? '语音输入（云端转写）'
          : hasBrowserSpeechSupport()
            ? '语音输入（浏览器听写）'
            : '语音输入（需配置 API）';

  return (
    <span
      className={`pl-voice-wrap is-${size} ${className ?? ''}`}
      data-no-longpress="true"
      data-no-canvas-pointer="true"
    >
      <button
        type="button"
        className={`pl-voice-btn is-${size} ${
          phase === 'recording'
            ? 'is-recording'
            : phase === 'transcribing'
              ? 'is-transcribing'
              : ''
        }`}
        disabled={disabled || phase === 'transcribing'}
        aria-label={
          phase === 'recording'
            ? '停止录音并转写'
            : phase === 'transcribing'
              ? '语音转写中'
              : ariaLabel
        }
        aria-pressed={phase === 'recording'}
        title={buttonTitle}
        onPointerDown={(e) => {
          // Keep cursor selection inside desktop input/textarea without disrupting touch activation on iPadOS.
          if (e.pointerType === 'mouse') {
            e.preventDefault();
          }
        }}
        onClick={() => {
          void handleMainClick();
        }}
      >
        {phase === 'idle' && <Mic size={iconSize} />}
        {phase === 'recording' && (
          <>
            <span className="pl-voice-dot" aria-hidden="true" />
            <Square size={stopIconSize} fill="currentColor" />
            <span className="pl-voice-timer">{formatElapsed(elapsedSec)}</span>
          </>
        )}
        {phase === 'transcribing' && (
          <>
            <Loader2 size={iconSize} className="pl-voice-spin" />
            <span className="pl-voice-label">转写中…</span>
          </>
        )}
      </button>

      {phase === 'recording' && (
        <button
          type="button"
          className={`pl-voice-cancel-btn is-${size}`}
          aria-label="取消录音"
          title="取消录音"
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse') {
              e.preventDefault();
            }
          }}
          onClick={handleCancel}
        >
          <X size={cancelIconSize} />
        </button>
      )}

      {errorMsg && (
        <span className="pl-voice-popover-err" role="alert">
          {errorMsg}
        </span>
      )}
    </span>
  );
};
