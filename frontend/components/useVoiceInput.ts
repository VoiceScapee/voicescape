/**
 * useVoiceInput — the browser-voice engine for the unified Buddy widget
 * (nav simplification Phase 4, Dec 5 2026: mic + Buddy are one widget).
 *
 * Extracted from PageVoiceMic (which is retired by the combine): speech
 * recognition + speech synthesis via the browser Web Speech API ($0).
 * No UI here — the widget renders the button, the transcript line, and
 * the spoken answer; this hook owns the recognizer lifecycle and the
 * voice-picking race.
 *
 * - start(): begins listening; interim results stream through
 *   `transcript`; on end, the final text is delivered to `onFinal`.
 * - speak(text): speaks the reply with the language-matched voice.
 *   Callers speak only voice-originated replies; typed replies stay
 *   silent (a spoken answer to a typed question would be a surprise).
 * - stop(): ends listening and cancels any speech.
 * - supported=false when the browser has no SpeechRecognition — the
 *   widget then leans on typed input (the universal fallback, C10).
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Lang } from "@/lib/i18n/dictionaries";

/* Minimal Web Speech API typings (browser-provided, no dependency). */
interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

export const VOICE_BCP47: Record<Lang, string> = {
  en: "en-US",
  es: "es-ES",
  zh: "zh-CN",
  ja: "ja-JP",
  ko: "ko-KR",
  vi: "vi-VN",
  id: "id-ID",
  th: "th-TH",
  tl: "fil-PH",
  tr: "tr-TR",
  hi: "hi-IN",
  ar: "ar-SA",
  pt: "pt-BR",
  fr: "fr-FR",
  de: "de-DE",
  it: "it-IT",
  sv: "sv-SE",
  lt: "lt-LT",
  ro: "ro-RO",
  ms: "ms-MY",
};

/**
 * Pick the best voice for a language. getVoices() is async on first load
 * (Chrome populates it after onvoiceschanged) — wait for it instead of
 * reading an empty list and falling back to the wrong language.
 */
function resolveVoice(code: string): Promise<SpeechSynthesisVoice | undefined> {
  const pick = (voices: SpeechSynthesisVoice[]) =>
    voices.find((v) => v.lang.toLowerCase().startsWith(code.toLowerCase())) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(code.split("-")[0].toLowerCase()));
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) {
      resolve(undefined);
      return;
    }
    const synth = window.speechSynthesis;
    if (synth.getVoices().length > 0) {
      resolve(pick(synth.getVoices()));
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      synth.onvoiceschanged = null;
      resolve(pick(synth.getVoices()));
    };
    synth.onvoiceschanged = finish;
    setTimeout(finish, 1200); // never wait forever on platforms that don't fire it
  });
}

export function useVoiceInput({
  lang,
  onFinal,
}: {
  /** App language (useLanguage) — voice follows the dapp's language. */
  lang: Lang;
  /** Called once with the final transcript when listening ends. */
  onFinal: (text: string) => void;
}) {
  const [supported, setSupported] = useState(true);
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recogRef = useRef<SpeechRecognitionLike | null>(null);
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  useEffect(() => {
    const SR = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!SR) setSupported(false);
    return () => {
      recogRef.current?.abort();
      window.speechSynthesis?.cancel();
    };
  }, []);

  const speak = useCallback(
    async (text: string) => {
      if (!("speechSynthesis" in window) || !text) return;
      window.speechSynthesis.cancel();
      const voice = await resolveVoice(VOICE_BCP47[lang] ?? "en-US");
      const u = new SpeechSynthesisUtterance(text);
      u.lang = VOICE_BCP47[lang] ?? "en-US";
      u.rate = 1.02;
      if (voice) u.voice = voice;
      window.speechSynthesis.speak(u);
    },
    [lang],
  );

  const stopSpeaking = useCallback(() => {
    window.speechSynthesis?.cancel();
  }, []);

  const stopListening = useCallback(() => {
    recogRef.current?.stop();
  }, []);

  const startListening = useCallback(() => {
    const SR = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!SR) {
      setSupported(false);
      return;
    }
    window.speechSynthesis?.cancel();
    const recog = new SR();
    recog.lang = VOICE_BCP47[lang] ?? "en-US";
    recog.interimResults = true;
    recog.maxAlternatives = 1;
    let finalText = "";
    recog.onresult = (e) => {
      const last = e.results[e.results.length - 1]?.[0];
      if (last) {
        finalText = last.transcript;
        setTranscript(finalText);
      }
    };
    recog.onerror = (e) => {
      const code = e.error || "unknown";
      setListening(false);
      if (code === "not-allowed" || code === "service-not-allowed") {
        setVoiceError("Mic blocked — allow microphone access or type below.");
      } else if (code === "audio-capture") {
        setVoiceError(
          "The mic is busy — if you're screen recording with microphone audio, " +
            "switch the recorder to internal audio only, or type below instead.",
        );
      } else if (code !== "no-speech" && code !== "aborted") {
        setVoiceError("Didn't catch that — try again or type it.");
      }
    };
    recog.onend = () => {
      setListening(false);
      recogRef.current = null;
      if (finalText.trim()) onFinalRef.current(finalText);
    };
    recogRef.current = recog;
    setTranscript("");
    setVoiceError(null);
    setListening(true);
    try {
      recog.start();
    } catch {
      setListening(false);
      recogRef.current = null;
      setVoiceError("Mic couldn't start — type below instead.");
    }
  }, [lang]);

  return {
    supported,
    listening,
    transcript,
    voiceError,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  };
}
