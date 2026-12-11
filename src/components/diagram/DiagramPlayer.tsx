import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderDiagramFrame } from "../../lib/diagram/renderer";
import { compileDiagramTimeline } from "../../lib/diagram/timeline";
import {
  DIAGRAM_HEIGHT,
  DIAGRAM_WIDTH,
  type DiagramScript,
} from "../../lib/diagram/types";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";

interface Props {
  script: DiagramScript;
  /** 初始是否自动播放（气泡预览里开启，画布卡片静止停尾帧）。 */
  autoPlay?: boolean;
  /** 紧凑模式（用于气泡内预览）。 */
  compact?: boolean;
  /** 允许键盘快捷键控制（用于放大播放弹层：←/→ 切步，空格播放/暂停）。 */
  keyboardControls?: boolean;
  /** 右侧额外动作按钮（例如画布卡片里的「微调」按钮）。 */
  extraActions?: React.ReactNode;
}

function stepIndexAt(starts: number[], t: number): number {
  let idx = 0;
  for (let i = 0; i < starts.length; i++) {
    if (t >= starts[i]! - 0.02) idx = i;
  }
  return idx;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export default function DiagramPlayer({
  script,
  autoPlay = false,
  compact = false,
  keyboardControls = false,
  extraActions,
}: Props) {
  const timeline = useMemo(() => compileDiagramTimeline(script), [script]);
  const [playing, setPlaying] = useState(autoPlay);
  // 静止模式默认停在完整画面（尾帧），一眼可读；自动播放则从 0 开始。
  const [time, setTime] = useState(autoPlay ? 0 : timeline.duration);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const timeRef = useRef<number>(time);
  timeRef.current = time;

  // 剧本更新（例如微调完成）后刷新画面：若开启 autoPlay 从头播，否则展示最新完整尾帧。
  useEffect(() => {
    const initTime = autoPlay ? 0 : timeline.duration;
    setPlaying(autoPlay);
    setTime(initTime);
    timeRef.current = initTime;
    startedAtRef.current = performance.now() - initTime * 1000;
  }, [script, timeline.duration, autoPlay]);

  const renderAt = useCallback(
    (t: number, isPlaying: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(DIAGRAM_WIDTH * dpr);
      const targetH = Math.round(DIAGRAM_HEIGHT * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const showCaption = isPlaying || t < timeline.duration - 0.05;
      renderDiagramFrame(canvas, script, timeline, t, { showCaption });
    },
    [script, timeline],
  );

  // 静止/拖拽/切步时渲染当前时间帧；播放中由 RAF 循环直接绘制 canvas 避免每帧触发 React 重渲染。
  useEffect(() => {
    if (playing) return;
    renderAt(time, false);
  }, [renderAt, time, playing]);

  // 播放循环：canvas 保持 60fps，仅以 ~10fps（及跨步/结束时）同步进度条与时钟 UI。
  useEffect(() => {
    if (!playing) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    const startOffset = timeRef.current >= timeline.duration - 0.02 ? 0 : timeRef.current;
    startedAtRef.current = performance.now() - startOffset * 1000;
    let lastUiSync = performance.now();
    let lastUiStep = stepIndexAt(timeline.stepStarts, startOffset);
    renderAt(startOffset, true);
    const tick = (now: number) => {
      const next = Math.min(timeline.duration, (now - startedAtRef.current) / 1000);
      timeRef.current = next;
      const stillPlaying = next < timeline.duration;
      renderAt(next, stillPlaying);
      const nextStep = stepIndexAt(timeline.stepStarts, next);
      if (!stillPlaying || nextStep !== lastUiStep || now - lastUiSync >= 100) {
        lastUiSync = now;
        lastUiStep = nextStep;
        setTime(next);
      }
      if (!stillPlaying) {
        setPlaying(false);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [playing, timeline.duration, timeline.stepStarts, renderAt]);

  // 计算每一步的结束定格点（用于「上一步 / 下一步」按步查看，完整展示该步动作与字幕）。
  const stepEndpoints = useMemo(() => {
    const starts = timeline.stepStarts;
    if (starts.length === 0) return [timeline.duration];
    return starts.map((start, idx) => {
      const nextStart = starts[idx + 1];
      if (nextStart === undefined) return Math.max(start, timeline.duration - 0.06);
      return Math.max(start, nextStart - 0.28);
    });
  }, [timeline]);

  const currentStepIndex = useMemo(
    () => stepIndexAt(timeline.stepStarts, time),
    [timeline.stepStarts, time],
  );

  const togglePlay = useCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (timeRef.current >= timeline.duration - 0.05) {
      timeRef.current = 0;
      setTime(0);
    }
    startedAtRef.current = performance.now() - timeRef.current * 1000;
    setPlaying(true);
  }, [playing, timeline.duration]);

  const replay = useCallback(() => {
    timeRef.current = 0;
    startedAtRef.current = performance.now();
    setTime(0);
    setPlaying(true);
  }, []);

  const jumpStep = useCallback(
    (delta: -1 | 1) => {
      const total = stepEndpoints.length;
      if (total <= 1) return;
      const targetIdx = Math.max(0, Math.min(total - 1, currentStepIndex + delta));
      const targetTime = stepEndpoints[targetIdx] ?? timeline.duration;
      setPlaying(false);
      timeRef.current = targetTime;
      startedAtRef.current = performance.now() - targetTime * 1000;
      setTime(targetTime);
    },
    [currentStepIndex, stepEndpoints, timeline.duration],
  );

  useEffect(() => {
    if (!keyboardControls) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (event.key === " ") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        jumpStep(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        jumpStep(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboardControls, togglePlay, jumpStep]);

  const sliderValue = timeline.duration > 0 ? Math.round((time / timeline.duration) * 1000) : 0;
  const totalSteps = timeline.stepStarts.length;

  return (
    <div className={`diagram-player ${compact ? "is-compact" : ""}`}>
      <div className="diagram-stage" onClick={togglePlay} title={playing ? "点击暂停" : "点击播放讲解"}>
        <canvas ref={canvasRef} className="diagram-canvas" />
      </div>
      <div
        className="diagram-controls nodrag nopan"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="diagram-ctl-btn"
          onClick={togglePlay}
          title={playing ? "暂停" : "播放动画"}
          aria-label={playing ? "暂停" : "播放动画"}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          type="button"
          className="diagram-ctl-btn"
          onClick={replay}
          title="从头播放"
          aria-label="从头播放"
        >
          <RotateCcw size={12} />
        </button>
        {totalSteps > 1 ? (
          <span className="diagram-stepper" aria-label="按步查看">
            <button
              type="button"
              className="diagram-ctl-btn"
              disabled={currentStepIndex <= 0}
              onClick={() => jumpStep(-1)}
              title="上一步"
              aria-label="上一步"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="diagram-step-count">
              {currentStepIndex + 1}/{totalSteps}
            </span>
            <button
              type="button"
              className="diagram-ctl-btn"
              disabled={currentStepIndex >= totalSteps - 1}
              onClick={() => jumpStep(1)}
              title="下一步"
              aria-label="下一步"
            >
              <ChevronRight size={13} />
            </button>
          </span>
        ) : null}
        <input
          type="range"
          className="diagram-seek"
          min={0}
          max={1000}
          value={sliderValue}
          aria-label="播放进度"
          onChange={(e) => {
            const next = (Number(e.target.value) / 1000) * timeline.duration;
            timeRef.current = next;
            setTime(next);
            if (playing) {
              startedAtRef.current = performance.now() - next * 1000;
            }
          }}
        />
        <span className="diagram-time">
          {formatClock(time)} / {formatClock(timeline.duration)}
        </span>
        {extraActions}
      </div>
    </div>
  );
}
