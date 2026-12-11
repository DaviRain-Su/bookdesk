import { describe, expect, test } from "bun:test";
import {
  activeCaptionAt,
  checkDiagramScript,
  compileDiagramTimeline,
  describeDiagramStreamProgress,
  diagramToBoardGraph,
  extractDiagramJson,
  formatCheckFeedback,
  type DiagramScript,
} from "../src/lib/diagram";
import { parseEdges, serializeEdges } from "../src/lib/board";

const sampleFlow: DiagramScript = {
  diagram: 1,
  title: "因果推进示例",
  structure: "flow",
  steps: [
    {
      say: "先看起点与终点，两者构成核心矛盾。",
      do: [
        {
          at: "起点",
          add: { id: "a", type: "rectangle", x: 100, y: 180, width: 200, height: 96, label: "起点", color: "blue" },
        },
        {
          at: "终点",
          add: { id: "b", type: "rectangle", x: 640, y: 180, width: 200, height: 96, label: "终点", color: "teal" },
        },
      ],
    },
    {
      say: "关键转折把两端连起来，事件由此推进。",
      do: [
        {
          at: "连起来",
          add: { id: "link", type: "arrow", from: "a", to: "b", label: "转折", color: "orange" },
        },
        {
          at: "推进",
          send: { along: "link", color: "red" },
        },
      ],
      pause: 0.5,
    },
  ],
};

describe("diagram check & timeline", () => {
  test("valid clean diagram passes without errors or warnings", () => {
    const report = checkDiagramScript(sampleFlow);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  test("detects missing arrow target, duplicate id, and out-of-order at cue", () => {
    const bad = {
      diagram: 1,
      steps: [
        {
          say: "甲先出场，然后乙才出场。",
          do: [
            { at: "乙", add: { id: "a", type: "rectangle", x: 100, y: 140, width: 160, height: 80, label: "乙" } },
            { at: "甲", add: { id: "a", type: "rectangle", x: 400, y: 140, width: 160, height: 80, label: "甲" } },
            { add: { id: "arrow1", type: "arrow", from: "a", to: "missing" } },
          ],
        },
      ],
    };
    const report = checkDiagramScript(bad);
    expect(report.errors.some((e) => e.includes("重复"))).toBe(true);
    expect(report.errors.some((e) => e.includes("出现在上一个动作的词之前"))).toBe(true);
    expect(report.errors.some((e) => e.includes("尚未添加到画布"))).toBe(true);
  });

  test("warns on partial overlap, arrow crossing box, label overflow, and caption floor", () => {
    const messy: DiagramScript = {
      diagram: 1,
      steps: [
        {
          say: "三个节点挤在一起，箭头穿过中间的框。",
          do: [
            {
              add: [
                {
                  id: "left",
                  type: "rectangle",
                  x: 80,
                  y: 180,
                  width: 140,
                  height: 50,
                  label: "这是一段非常非常长一定会撑破小矩形框体的标签文字",
                },
                { id: "mid", type: "rectangle", x: 380, y: 180, width: 160, height: 90, label: "中间阻挡" },
                { id: "mid2", type: "rectangle", x: 480, y: 210, width: 160, height: 90, label: "半重叠" },
                { id: "right", type: "rectangle", x: 720, y: 180, width: 160, height: 90, label: "右侧" },
                { id: "low", type: "rectangle", x: 100, y: 420, width: 160, height: 80, label: "掉进字幕区" },
                { id: "cross", type: "arrow", from: "left", to: "right" },
              ],
            },
          ],
        },
      ],
    };
    const report = checkDiagramScript(messy);
    expect(report.errors).toEqual([]);
    expect(report.warnings.some((w) => w.includes("溢出框体"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("半重叠"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("穿过了非端点元素"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("底部字幕区"))).toBe(true);
    expect(formatCheckFeedback(report)).toContain("警告:");
  });

  test("fails when two standalone text labels heavily cover each other", () => {
    const overlappingText: DiagramScript = {
      diagram: 1,
      steps: [
        {
          say: "两个标题重叠了。",
          do: [
            {
              add: [
                { id: "t1", type: "text", x: 200, y: 150, text: "重叠标题甲" },
                { id: "t2", type: "text", x: 205, y: 152, text: "重叠标题乙" },
              ],
            },
          ],
        },
      ],
    };
    const report = checkDiagramScript(overlappingText);
    expect(report.errors.some((e) => e.includes("严重重叠"))).toBe(true);
  });

  test("extracts JSON from markdown fences or surrounding prose", () => {
    const fenced = "好的，这是图解：\n```json\n{\"diagram\": 1, \"steps\": []}\n```\n希望有帮助。";
    const res1 = extractDiagramJson(fenced);
    expect(res1.ok).toBe(true);

    const bare = "说明文字 {\"diagram\": 1, \"steps\": []} 结束";
    const res2 = extractDiagramJson(bare);
    expect(res2.ok).toBe(true);

    const broken = "这里没有 JSON";
    const res3 = extractDiagramJson(broken);
    expect(res3.ok).toBe(false);
  });

  test("compiles deterministic timeline with synced cues and captions", () => {
    const timeline = compileDiagramTimeline(sampleFlow);
    expect(timeline.duration).toBeGreaterThan(3);
    expect(timeline.captions).toHaveLength(2);
    expect(timeline.events.length).toBe(4);
    expect(activeCaptionAt(timeline, 0.1)).toBe(sampleFlow.steps[0].say);
    expect(activeCaptionAt(timeline, timeline.stepStarts[1] + 0.1)).toBe(sampleFlow.steps[1].say);
    const addA = timeline.events.find((e) => e.kind === "add" && e.element.id === "a");
    const addB = timeline.events.find((e) => e.kind === "add" && e.element.id === "b");
    expect(addA && addB && addA.t0 < addB.t0).toBe(true);
  });

  test("converts diagram script into non-overlapping React Flow nodes & labeled edges", () => {
    const plan = diagramToBoardGraph(sampleFlow, {
      existingRects: [{ x: 0, y: 0, width: 640, height: 640 }],
      anchor: { x: 100, y: 100 },
      bookId: "book-1",
      source: "测试书",
      createId: (prefix, idx) => `${prefix}-${idx}`,
    });

    expect(plan.nodes).toHaveLength(2);
    expect(plan.edges).toHaveLength(1);
    expect(plan.edges[0]?.label).toBe("转折");
    expect(plan.edges[0]?.source).toBe("text-0");
    expect(plan.edges[0]?.target).toBe("text-1");

    // 应避开 existingRects (0..640, 0..640)
    const overlapsExisting = plan.nodes.some(
      (n) => n.position.x < 640 && n.position.y < 640 && n.position.x + 228 > 0 && n.position.y + 128 > 0,
    );
    expect(overlapsExisting).toBe(false);

    // 序列化再反序列化后，连线标签和箭头应完整保留
    const roundTrip = parseEdges(serializeEdges(plan.edges));
    expect(roundTrip[0]?.label).toBe("转折");
    expect(roundTrip[0]?.markerEnd).toBeDefined();
  });

  test("respects updates and removes when converting to board cards", () => {
    const evolving: DiagramScript = {
      diagram: 1,
      steps: [
        {
          say: "旧方案被淘汰，新方案登场。",
          do: [
            {
              add: [
                { id: "old", type: "rectangle", x: 80, y: 160, width: 180, height: 80, label: "旧方案" },
                { id: "mid", type: "rectangle", x: 120, y: 180, width: 180, height: 80, label: "过渡态" },
                { id: "new", type: "rectangle", x: 130, y: 190, width: 180, height: 80, label: "新方案", color: "teal" },
              ],
            },
            { remove: "old" },
            { update: { id: "new", label: "最终方案" } },
          ],
        },
      ],
    };
    const plan = diagramToBoardGraph(evolving, {
      existingRects: [],
      anchor: { x: 0, y: 0 },
      createId: (p, i) => `${p}-${i}`,
    });
    expect(plan.nodes).toHaveLength(2);
    expect(plan.nodes.some((n) => n.data.title === "最终方案")).toBe(true);
    expect(plan.nodes.some((n) => n.data.title === "旧方案")).toBe(false);

    // 原本紧挨的两个卡片经过松弛后不应互相压住
    const [n1, n2] = plan.nodes;
    const dx = Math.abs(n1!.position.x - n2!.position.x);
    const dy = Math.abs(n1!.position.y - n2!.position.y);
    expect(dx >= 228 || dy >= 128).toBe(true);
  });

  test("picks vertical handles for top-to-bottom layout and persists handles across round-trip", () => {
    const vertical: DiagramScript = {
      diagram: 1,
      steps: [
        {
          say: "上层决定下层。",
          do: [
            {
              add: [
                { id: "top", type: "rectangle", x: 360, y: 80, width: 200, height: 80, label: "顶层前提" },
                { id: "bot", type: "rectangle", x: 360, y: 300, width: 200, height: 80, label: "底层结论" },
                { id: "down", type: "arrow", from: "top", to: "bot", label: "推出" },
              ],
            },
          ],
        },
      ],
    };
    const plan = diagramToBoardGraph(vertical, {
      existingRects: [],
      anchor: { x: 0, y: 0 },
      quoteLocation: {
        bookId: "b1",
        cfi: "epubcfi(/6/4)",
        spineIndex: 1,
        href: "ch2.xhtml",
        pageLabel: "第二章",
        charOffset: null,
      },
      createId: (p, i) => `${p}-${i}`,
    });
    expect(plan.edges[0]?.sourceHandle).toBe("bottom");
    expect(plan.edges[0]?.targetHandle).toBe("top");
    expect((plan.nodes[0]?.data as { quoteLocation?: { cfi?: string } }).quoteLocation?.cfi).toBe(
      "epubcfi(/6/4)",
    );

    const rt = parseEdges(serializeEdges(plan.edges));
    expect(rt[0]?.sourceHandle).toBe("bottom");
    expect(rt[0]?.targetHandle).toBe("top");
  });

  test("describes live streaming progress by step count", () => {
    expect(describeDiagramStreamProgress('{"diagram":1,"title":"测试"', false)).toContain("规划");
    expect(
      describeDiagramStreamProgress('{"steps":[{"say":"一"},{"say":"二"}]}', false),
    ).toContain("第 2 步");
    expect(describeDiagramStreamProgress('{"steps":[{"say":"一"}]}', true)).toContain("优化布局");
  });

  test("auto-links generated board cards back to referenced source cards via refCardIds", () => {
    const synthesis: DiagramScript = {
      diagram: 1,
      title: "跨书观点对照",
      structure: "comparison",
      steps: [
        {
          say: "两本书对秩序的看法形成呼应。",
          do: [
            {
              add: [
                {
                  id: "a",
                  type: "rectangle",
                  x: 100,
                  y: 160,
                  width: 220,
                  height: 90,
                  label: "书甲：制度约束",
                  color: "blue",
                  refCardIds: ["card-a"],
                },
                {
                  id: "b",
                  type: "rectangle",
                  x: 560,
                  y: 160,
                  width: 220,
                  height: 90,
                  label: "书乙：自发演化",
                  color: "teal",
                  refCardIds: ["card-b"],
                },
                { id: "cmp", type: "arrow", from: "a", to: "b", label: "对照" },
              ],
            },
          ],
        },
      ],
    };

    const plan = diagramToBoardGraph(synthesis, {
      existingRects: [
        { x: 0, y: 0, width: 300, height: 200 },
        { x: 0, y: 240, width: 300, height: 200 },
      ],
      existingNodeRects: {
        "card-a": { x: 0, y: 0, width: 300, height: 200 },
        "card-b": { x: 0, y: 240, width: 300, height: 200 },
      },
      anchor: { x: 400, y: 0 },
      createId: (p, i) => `${p}-${i}`,
    });

    const refEdges = plan.edges.filter((e) => e.id.startsWith("e-ref-"));
    expect(refEdges).toHaveLength(2);
    expect(refEdges.some((e) => e.source === "card-a" && e.target === "text-0")).toBe(true);
    expect(refEdges.some((e) => e.source === "card-b" && e.target === "text-1")).toBe(true);
  });
});
