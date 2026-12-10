import { useEffect, useMemo, useRef, useState } from "react";
import {
  DIAGRAM_HEIGHT,
  DIAGRAM_WIDTH,
  compileDiagramTimeline,
  renderDiagramFrame,
  type DiagramScript,
} from "../../lib/diagram";
import { Pause, Play, RotateCcw } from "lucide-react";

interface Props {
  script: DiagramScript;
  /** 初始是否自动播放（气泡预览里开启，画布卡片静止停尾帧）。 */
  autoPlay?: boolean;
  /** 紧凑模式（用于气泡内预览）。 */
  compact?: boolean;
  /** 右侧额外动作按钮（例如画布卡片里的「微调」按钮）。 */
  extraActions?: React.ReactNode;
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
  extraActions,
}: Props) {
  const timeline = useMemo(() => compileDiagramTimeline(script), [script]);
  const [playing, setPlaying] = useState(autoPlay);
  // 静止模式默认停在完整画面（尾帧），一眼可读；自动播放则从 0 开始。
  const [time, setTime] = useState(autoPlay ? 0 : timeline.duration);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);

  // 剧本更新（例如微调完成）后刷新画面：若开启 autoPlay 从头播，否则展示最新完整尾帧。
  useEffect(() => {
    setPlaying(autoPlay);
    setTime(autoPlay ? 0 : timeline.duration);
  }, [script, timeline.duration, autoPlay]);

  // 渲染当前时间帧
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(DIAGRAM_WIDTH * dpr);
    const targetH = Math.round(DIAGRAM_HEIGHT * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const showCaption = playing || time < timeline.duration - 0.05;
    renderDiagramFrame(canvas, script, timeline, time, { showCaption });
  }, [script, timeline, time, playing]);

  // 播放循环
  useEffect(() => {
    if (!playing) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }
    const startOffset = time >= timeline.duration - 0.02 ? 0 : time;
    startedAtRef.current = performance.now() - startOffset * 1000;
    const tick = (now: number) => {
      const next = Math.min(timeline.duration, (now - startedAtRef.current) / 1000);
      setTime(next);
      if (next >= timeline.duration) {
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
  }, [playing, timeline.duration]);

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (time >= timeline.duration - 0.05) {
      setTime(0);
    }
    setPlaying(true);
  };

  const replay = () => {
    setTime(0);
    setPlaying(true);
  };

  const sliderValue = timeline.duration > 0 ? Math.round((time / timeline.duration) * 1000) : 0;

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
        <input
          type="range"
          className="diagram-seek"
          min={0}
          max={1000}
          value={sliderValue}
          aria-label="播放进度"
          onChange={(e) => {
            const next = (Number(e.target.value) / 1000) * timeline.duration;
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
