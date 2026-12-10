import {
  type DiagramAction,
  type DiagramColor,
  type DiagramElementSpec,
  type DiagramScript,
  type DiagramSendSpec,
  type DiagramUpdateSpec,
  type EnterStyle,
} from "./types";
import { findPhraseTokens, tokenizeText } from "./text";

export interface CaptionCue {
  stepIndex: number;
  text: string;
  t0: number;
  t1: number;
}

export interface TimedAddEvent {
  kind: "add";
  element: DiagramElementSpec;
  enter: EnterStyle;
  t0: number;
  t1: number;
}

export interface TimedUpdateEvent {
  kind: "update";
  update: DiagramUpdateSpec;
  t0: number;
  t1: number;
}

export interface TimedRemoveEvent {
  kind: "remove";
  ids: string[];
  t0: number;
  t1: number;
}

export interface TimedPulseEvent {
  kind: "pulse";
  ids: string[];
  t0: number;
  t1: number;
}

export interface TimedSendEvent {
  kind: "send";
  along: string[];
  color?: DiagramColor | string;
  reverse: boolean;
  t0: number;
  t1: number;
}

export type TimedEvent =
  | TimedAddEvent
  | TimedUpdateEvent
  | TimedRemoveEvent
  | TimedPulseEvent
  | TimedSendEvent;

export interface CompiledTimeline {
  duration: number;
  captions: CaptionCue[];
  events: TimedEvent[];
  stepStarts: number[];
}

/** 根据中英文字符数估算一句话舒适阅读的时长（秒）。 */
export function estimateSayDuration(say: string): number {
  const trimmed = say.trim();
  if (!trimmed) return 0;
  let units = 0;
  for (const ch of trimmed) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) units += 1;
    else if (/[a-z0-9]/i.test(ch)) units += 0.36;
    else if (/[，,、；;：:]/.test(ch)) units += 0.7;
    else if (/[。！？.!?]/.test(ch)) units += 1.0;
  }
  return Math.max(1.5, Math.min(12, 0.5 + units / 4.8));
}

function defaultActionDuration(action: DiagramAction): number {
  if (action.add !== undefined) return action.enter === "none" ? 0.01 : 0.45;
  if (action.update !== undefined) return 0.4;
  if (action.remove !== undefined) return 0.35;
  if (action.pulse !== undefined) return 0.65;
  if (action.send !== undefined) return 0.85;
  return 0.4;
}

function resolveCueTime(
  action: DiagramAction,
  words: string[],
  sayDuration: number,
  anchor: { wordIdx: number; cursor: number },
): number {
  if (typeof action.at === "number" && Number.isFinite(action.at)) {
    return Math.max(0, action.at);
  }
  if (typeof action.at === "string" && words.length > 0 && sayDuration > 0) {
    const phrase = tokenizeText(action.at);
    const found = findPhraseTokens(phrase, words, anchor.wordIdx);
    if (found >= 0) {
      anchor.wordIdx = found;
      return (found / Math.max(1, words.length)) * sayDuration * 0.88;
    }
  }
  return anchor.cursor;
}

/** 将 DiagramScript 编译成确定性的播放时间轴，支持任意时间点 seek。 */
export function compileDiagramTimeline(script: DiagramScript): CompiledTimeline {
  const captions: CaptionCue[] = [];
  const events: TimedEvent[] = [];
  const stepStarts: number[] = [];

  let cursor = 0;
  const STEP_GAP = 0.25;

  script.steps.forEach((step, stepIndex) => {
    stepStarts.push(cursor);
    const say = (step.say ?? "").trim();
    const words = say ? tokenizeText(say) : [];
    const sayDuration = say ? estimateSayDuration(say) : 0;
    const actions = Array.isArray(step.do) ? step.do : [];
    const anchor = { wordIdx: 0, cursor: 0 };

    let stepMaxEnd = sayDuration;

    for (const action of actions) {
      const localStart = resolveCueTime(action, words, sayDuration, anchor);
      const dur =
        typeof action.duration === "number" && Number.isFinite(action.duration)
          ? Math.max(0, action.duration)
          : defaultActionDuration(action);

      let localEnd = localStart + dur;

      if (action.add !== undefined) {
        const list = Array.isArray(action.add) ? action.add : [action.add];
        let offset = localStart;
        const stagger = list.length > 1 ? Math.min(dur, 0.24) : dur;
        for (const el of list) {
          const enter: EnterStyle = el.enter ?? action.enter ?? "draw";
          const elDur = enter === "none" ? 0.01 : dur;
          events.push({
            kind: "add",
            element: el,
            enter,
            t0: cursor + offset,
            t1: cursor + offset + elDur,
          });
          localEnd = Math.max(localEnd, offset + elDur);
          offset += enter === "none" ? 0 : stagger;
        }
      } else if (action.update !== undefined) {
        const list = Array.isArray(action.update) ? action.update : [action.update];
        for (const u of list) {
          events.push({
            kind: "update",
            update: u,
            t0: cursor + localStart,
            t1: cursor + localStart + dur,
          });
        }
      } else if (action.remove !== undefined) {
        const ids = Array.isArray(action.remove) ? action.remove : [action.remove];
        events.push({
          kind: "remove",
          ids,
          t0: cursor + localStart,
          t1: cursor + localStart + dur,
        });
      } else if (action.pulse !== undefined) {
        const ids = Array.isArray(action.pulse) ? action.pulse : [action.pulse];
        events.push({
          kind: "pulse",
          ids,
          t0: cursor + localStart,
          t1: cursor + localStart + dur,
        });
      } else if (action.send !== undefined) {
        const raw = action.send;
        const spec: DiagramSendSpec =
          typeof raw === "object" && raw !== null && !Array.isArray(raw)
            ? raw
            : { along: raw as string | string[] };
        const along = Array.isArray(spec.along) ? spec.along : [spec.along];
        events.push({
          kind: "send",
          along,
          color: spec.color,
          reverse: Boolean(spec.reverse),
          t0: cursor + localStart,
          t1: cursor + localStart + dur,
        });
      }

      anchor.cursor = localEnd;
      stepMaxEnd = Math.max(stepMaxEnd, localEnd);
    }

    const pause = typeof step.pause === "number" && Number.isFinite(step.pause) ? Math.max(0, step.pause) : 0;
    const stepLen = Math.max(0.6, stepMaxEnd) + pause;

    if (say) {
      captions.push({
        stepIndex,
        text: say,
        t0: cursor,
        t1: cursor + stepLen,
      });
    }

    cursor += stepLen + (stepIndex < script.steps.length - 1 ? STEP_GAP : 0);
  });

  return {
    duration: Math.max(0.5, cursor),
    captions,
    events,
    stepStarts,
  };
}

export function activeCaptionAt(timeline: CompiledTimeline, t: number): string {
  for (const cue of timeline.captions) {
    if (t >= cue.t0 && t <= cue.t1) return cue.text;
  }
  return "";
}
