import { expect, test } from "bun:test";
import {
  makeLabEnvelope, parseLabEnvelope, prepareLegacyCanvas,
  type LegacyCanvasSnapshot,
} from "../src/lib/canvasLab";

const fixture = (): LegacyCanvasSnapshot => ({
  nodes: [
    { id: "a", type: "book", position: { x: -80, y: 25 }, data: { bookId: "book-1", cfi: "epubcfi(/6/2)", reveal: { query: "临时" } }, style: { width: 640 } },
    { id: "b", type: "text", position: { x: 700, y: 25 }, data: { cardId: "card-1", sourceBookId: "book-1", quote: "原文", quoteLocation: { cfi: "epubcfi(/6/2)", charOffset: 8, href: "a.xhtml" } } },
    { id: "c", type: "image", position: { x: 700, y: 320 }, data: { src: "books://localhost/image/a.png", imageRelPath: "images/a.png" } },
    { id: "d", type: "character", position: { x: 1100, y: 25 }, data: { characterId: "person-1", name: "人物" } },
  ],
  edges: [{ id: "e", source: "a", target: "b" }],
  viewport: { x: 120, y: -80, zoom: 0.5 },
});

test("imports four card kinds and connections without changing originals or business references", () => {
  const source = fixture();
  const before = structuredClone(source);
  const converted = prepareLegacyCanvas(source);
  expect(converted.cards.map((c) => c.type)).toEqual(["bookdesk-book", "bookdesk-note", "bookdesk-image", "bookdesk-character"]);
  expect(converted.connections[0]?.fromId).toBe(converted.cards[0]?.id);
  expect(converted.connections[0]?.toId).toBe(converted.cards[1]?.id);
  expect(JSON.parse(converted.cards[1]!.dataJson)).toEqual(source.nodes[1]!.data);
  expect(JSON.parse(converted.cards[0]!.dataJson)).not.toHaveProperty("reveal");
  expect(JSON.parse(converted.cards[0]!.dataJson).bookId).toBe("book-1");
  expect(source).toEqual(before);
  const world = { x: 321, y: -54 };
  expect((world.x + converted.camera.x) * converted.camera.z).toBe(world.x * 0.5 + 120);
  expect((world.y + converted.camera.y) * converted.camera.z).toBe(world.y * 0.5 - 80);
});

test("supports empty boards, duplicate book instances and warns about orphan edges", () => {
  expect(prepareLegacyCanvas({ nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }).cards).toEqual([]);
  const source = fixture();
  source.nodes.push({ ...source.nodes[0]!, id: "second-instance" });
  source.edges.push({ id: "missing", source: "a", target: "gone" });
  const converted = prepareLegacyCanvas(source);
  expect(new Set(converted.cards.map((c) => c.id)).size).toBe(5);
  expect(converted.connections).toHaveLength(1);
  expect(converted.warnings).toHaveLength(1);
});

test("refuses unsupported or corrupt source layouts rather than dropping data", () => {
  for (const mutate of [
    (s: LegacyCanvasSnapshot) => { s.nodes.push(s.nodes[0]!); },
    (s: LegacyCanvasSnapshot) => { s.nodes[0]!.type = "future"; },
    (s: LegacyCanvasSnapshot) => { s.nodes[0]!.position.x = Infinity; },
    (s: LegacyCanvasSnapshot) => { s.viewport.zoom = 0; },
    (s: LegacyCanvasSnapshot) => { s.nodes[0]!.style = { width: -1 }; },
  ]) {
    const source = fixture(); mutate(source);
    expect(() => prepareLegacyCanvas(source)).toThrow();
  }
});

test("versioned envelope roundtrips document, session and independent reading progress", () => {
  const doc = { store: {}, schema: {} };
  const env = makeLabEnvelope("board-1", doc, null, { "book-1": { cfi: "new-cfi", spineIndex: 1, percent: 0.2, chapter: "章" } }, []);
  const saved = JSON.stringify(env);
  expect(parseLabEnvelope(saved, "board-1")).toEqual(env);
  expect(() => parseLabEnvelope(saved, "other-board")).toThrow();
  expect(() => parseLabEnvelope(JSON.stringify({ ...env, version: 2 }), "board-1")).toThrow();
  expect(() => parseLabEnvelope(JSON.stringify({ ...env, document: [] }), "board-1")).toThrow();
  expect(() => parseLabEnvelope("{", "board-1")).toThrow();
  expect(() => parseLabEnvelope(JSON.stringify({ ...env, reading: { bad: { cfi: "x", percent: Infinity } } }), "board-1")).toThrow();
});
