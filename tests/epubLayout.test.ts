import { expect, test } from "bun:test";
import type { Contents, Rendition } from "epubjs";
import {
  normalizePaginatedDocument,
  rewriteViewportUnitValue,
  stabilizeRenditionPagination,
} from "../src/lib/epubLayout";

class FakeStyle {
  private values = new Map<string, { value: string; priority: string }>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.values.set(key, { value, priority: "" });
    }
  }

  getPropertyValue(prop: string): string {
    return this.values.get(prop)?.value ?? "";
  }

  getPropertyPriority(prop: string): string {
    return this.values.get(prop)?.priority ?? "";
  }

  setProperty(prop: string, value: string, priority = ""): void {
    this.values.set(prop, { value, priority });
  }

  removeProperty(prop: string): string {
    const prev = this.values.get(prop)?.value ?? "";
    this.values.delete(prop);
    return prev;
  }

  get position() {
    return this.getPropertyValue("position") || "static";
  }
  get display() {
    return this.getPropertyValue("display") || "block";
  }
  get transform() {
    return this.getPropertyValue("transform") || "none";
  }
  get perspective() {
    return this.getPropertyValue("perspective") || "none";
  }
  get filter() {
    return this.getPropertyValue("filter") || "none";
  }
  get marginLeft() {
    return this.getPropertyValue("margin-left") || "0px";
  }
  get marginRight() {
    return this.getPropertyValue("margin-right") || "0px";
  }
  get marginTop() {
    return this.getPropertyValue("margin-top") || "0px";
  }
  get marginBottom() {
    return this.getPropertyValue("margin-bottom") || "0px";
  }
  get textAlign() {
    return this.getPropertyValue("text-align") || "start";
  }
}

interface FakeEl {
  tag: string;
  parentElement: FakeEl | null;
  children: FakeEl[];
  style: FakeStyle;
  computed: FakeStyle;
  hasInlineStyle: boolean;
}

function makeEl(
  tag: string,
  computed: Record<string, string> = {},
  inline: Record<string, string> = {},
): FakeEl {
  return {
    tag,
    parentElement: null,
    children: [],
    style: new FakeStyle(inline),
    computed: new FakeStyle(computed),
    hasInlineStyle: Object.keys(inline).length > 0,
  };
}

function append(parent: FakeEl, ...children: FakeEl[]) {
  for (const child of children) {
    child.parentElement = parent;
    parent.children.push(child);
  }
}

function collectDescendants(root: FakeEl): FakeEl[] {
  const out: FakeEl[] = [];
  const walk = (el: FakeEl) => {
    for (const child of el.children) {
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function makeDoc(
  body: FakeEl,
  sheetRules: Array<Record<string, string>> = [],
): { doc: Document; root: FakeEl; rules: FakeStyle[] } {
  const root = makeEl("html");
  append(root, body);
  const rules = sheetRules.map((decl) => new FakeStyle(decl));
  const doc = {
    documentElement: root,
    body: Object.assign(body, {
      querySelectorAll(selector: string) {
        const all = collectDescendants(body);
        if (selector === "*") return all;
        if (selector === "[style]") return all.filter((el) => el.hasInlineStyle);
        return [];
      },
    }),
    styleSheets: rules.length > 0 ? [{ cssRules: rules.map((style) => ({ style })) }] : [],
    contains(target: FakeEl) {
      return target === root || target === body || collectDescendants(body).includes(target);
    },
    defaultView: {
      getComputedStyle(el: FakeEl) {
        return el.computed;
      },
    },
  } as unknown as Document;
  return { doc, root, rules };
}

test("rewriteViewportUnitValue rewrites expanding-axis viewport units only", () => {
  expect(rewriteViewportUnitValue("100vw", "horizontal")).toBe(
    "calc(100 * var(--bookdesk-page-vw))",
  );
  expect(rewriteViewportUnitValue("calc(80dvw - 12px)", "horizontal")).toBe(
    "calc(calc(80 * var(--bookdesk-page-vw)) - 12px)",
  );
  expect(rewriteViewportUnitValue("12.5svw", "horizontal")).toBe(
    "calc(12.5 * var(--bookdesk-page-vw))",
  );
  expect(rewriteViewportUnitValue("100vh", "horizontal")).toBeNull();
  expect(rewriteViewportUnitValue("50%", "horizontal")).toBeNull();
  expect(rewriteViewportUnitValue("my-vw-token", "horizontal")).toBeNull();

  expect(rewriteViewportUnitValue("100vh", "vertical")).toBe(
    "calc(100 * var(--bookdesk-page-vh))",
  );
  expect(rewriteViewportUnitValue("90lvh", "vertical")).toBe(
    "calc(90 * var(--bookdesk-page-vh))",
  );
  expect(rewriteViewportUnitValue("100vw", "vertical")).toBeNull();
});

test("demotes uncontained absolute title-page blocks while preserving positive margins", () => {
  const body = makeEl("body");
  const chubanshe = makeEl("div", {
    position: "absolute",
    bottom: "12%",
    left: "0%",
    width: "100%",
    "margin-top": "32px",
    "margin-left": "0px",
    "text-align": "center",
  });
  append(body, chubanshe);
  const { doc } = makeDoc(body);

  const changed = normalizePaginatedDocument(doc, { axis: "horizontal", columnWidth: 714 });
  expect(changed).toBe(1);
  expect(chubanshe.style.getPropertyValue("position")).toBe("static");
  expect(chubanshe.style.getPropertyPriority("position")).toBe("important");
  expect(chubanshe.style.getPropertyValue("bottom")).toBe("auto");
  expect(chubanshe.style.getPropertyValue("left")).toBe("auto");
  expect(chubanshe.style.getPropertyValue("max-width")).toBe("100%");
  expect(chubanshe.style.getPropertyValue("margin-top")).toBe("");
});

test("centers negative-margin absolute blocks and clears translate transforms", () => {
  const body = makeEl("body");
  const juzhong = makeEl("div", {
    position: "absolute",
    left: "50%",
    top: "50%",
    "margin-left": "-240px",
    "margin-top": "-80px",
    "text-align": "center",
    transform: "translate(-50%, -50%)",
  });
  const kaozuo = makeEl("div", {
    position: "absolute",
    left: "10%",
    "margin-left": "-40px",
    "text-align": "left",
  });
  append(body, juzhong, kaozuo);
  const { doc } = makeDoc(body);

  normalizePaginatedDocument(doc, { axis: "horizontal", columnWidth: 714 });
  expect(juzhong.style.getPropertyValue("margin-left")).toBe("auto");
  expect(juzhong.style.getPropertyValue("margin-right")).toBe("auto");
  expect(juzhong.style.getPropertyValue("margin-top")).toBe("0");
  expect(juzhong.style.getPropertyValue("transform")).toBe("none");

  expect(kaozuo.style.getPropertyValue("margin-left")).toBe("0");
  expect(kaozuo.style.getPropertyValue("margin-right")).toBe("");
});

test("re-reads percentage negative margins after demoting from position:absolute", () => {
  const body = makeEl("body");
  const juzhong = makeEl("div", {
    position: "absolute",
    left: "50%",
    "text-align": "center",
    "margin-left": "0px",
  });
  append(body, juzhong);
  const { doc } = makeDoc(body);
  // 模拟首次 layout.format 时 iframe 初始宽为 0：absolute 状态 margin-left 解析为 0px，
  // 退回 static 后才按 body 栏宽解析出真实负外边距。
  (doc as unknown as { defaultView: { getComputedStyle: (el: FakeEl) => FakeStyle } }).defaultView.getComputedStyle =
    (el: FakeEl) => {
      if (el === juzhong && juzhong.style.getPropertyValue("position") === "static") {
        return new FakeStyle({
          position: "static",
          "text-align": "center",
          "margin-left": "-285.5px",
        });
      }
      return el.computed;
    };

  normalizePaginatedDocument(doc, { axis: "horizontal", columnWidth: 714 });
  expect(juzhong.style.getPropertyValue("position")).toBe("static");
  expect(juzhong.style.getPropertyValue("margin-left")).toBe("auto");
  expect(juzhong.style.getPropertyValue("margin-right")).toBe("auto");
});

test("preserves contained absolute elements and handles nested uncontained and fixed blocks", () => {
  const body = makeEl("body");

  const relWrapper = makeEl("div", { position: "relative" });
  const containedAbs = makeEl("span", { position: "absolute" });
  const uncontainedFixed = makeEl("div", { position: "fixed" });
  append(relWrapper, containedAbs, uncontainedFixed);

  const transformWrapper = makeEl("div", { transform: "scale(1)" });
  const containedFixed = makeEl("div", { position: "fixed" });
  append(transformWrapper, containedFixed);

  const outerAbs = makeEl("div", { position: "absolute" });
  const innerAbs = makeEl("div", { position: "absolute" });
  append(outerAbs, innerAbs);

  append(body, relWrapper, transformWrapper, outerAbs);
  const { doc } = makeDoc(body);

  normalizePaginatedDocument(doc, { axis: "horizontal", columnWidth: 714 });
  expect(containedAbs.style.getPropertyValue("position")).toBe("");
  expect(uncontainedFixed.style.getPropertyValue("position")).toBe("static");
  expect(containedFixed.style.getPropertyValue("position")).toBe("");
  expect(outerAbs.style.getPropertyValue("position")).toBe("static");
  expect(innerAbs.style.getPropertyValue("position")).toBe("static");
});

test("rewrites stylesheet and inline viewport units and updates sizing when axis switches", () => {
  const body = makeEl("body", { position: "absolute" });
  const box = makeEl(
    "div",
    { position: "absolute" },
    { width: "100vw", height: "80vh" },
  );
  append(body, box);
  const { doc, root, rules } = makeDoc(body, [{ width: "100vw", height: "100vh" }]);

  normalizePaginatedDocument(doc, { axis: "horizontal", columnWidth: 700, pageHeight: 760 });
  expect(root.style.getPropertyValue("--bookdesk-page-vw")).toBe("7px");
  expect(root.style.getPropertyValue("--bookdesk-page-vh")).toBe("7.6px");
  expect(rules[0]!.getPropertyValue("width")).toBe("calc(100 * var(--bookdesk-page-vw))");
  expect(rules[0]!.getPropertyValue("height")).toBe("100vh");
  expect(box.style.getPropertyValue("width")).toBe("calc(100 * var(--bookdesk-page-vw))");
  expect(body.style.getPropertyValue("position")).toBe("static");
  expect(box.style.getPropertyValue("max-width")).toBe("100%");

  // Simulate axis switch to vertical on the already-normalized document.
  box.computed.setProperty("position", "static");
  body.computed.setProperty("position", "static");
  normalizePaginatedDocument(doc, { axis: "vertical", columnWidth: 700, pageHeight: 760 });
  expect(rules[0]!.getPropertyValue("height")).toBe("calc(100 * var(--bookdesk-page-vh))");
  expect(box.style.getPropertyValue("max-height")).toBe("100%");
  expect(box.style.getPropertyValue("width")).toBe("auto");
  expect(box.style.getPropertyValue("max-width")).toBe("");
});

test("stabilizeRenditionPagination hooks layout.format and vertical manager.prev idempotently", async () => {
  const body = makeEl("body");
  const abs = makeEl("div", { position: "absolute", width: "100%" });
  append(body, abs);
  const { doc } = makeDoc(body);

  let formatCalls = 0;
  const layout = {
    name: "reflowable",
    _flow: "paginated",
    width: 780,
    height: 760,
    columnWidth: 716,
    gap: 64,
    divisor: 1,
    format() {
      formatCalls += 1;
    },
  };

  let currentSection = { id: "ch-2" };
  const prevSection = { id: "ch-1" };
  const scrolls: Array<[number, number, boolean | undefined]> = [];
  let crossBoundary = true;
  const manager = {
    isPaginated: true,
    settings: { axis: "vertical" },
    container: { scrollHeight: 2280 } as HTMLElement,
    layout: { height: 760 },
    views: {
      first: () => ({ section: currentSection }),
    },
    prev() {
      if (crossBoundary) currentSection = prevSection;
      return Promise.resolve("ok");
    },
    scrollTo(x: number, y: number, silent?: boolean) {
      scrolls.push([x, y, silent]);
    },
  };

  const listeners = new Map<string, Set<() => void>>();
  const rendition = {
    _layout: layout,
    manager,
    on(event: string, fn: () => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    off(event: string, fn: () => void) {
      listeners.get(event)?.delete(fn);
    },
  };

  const unpatch = stabilizeRenditionPagination(rendition as unknown as Rendition);
  // Trigger events again to confirm idempotent patching.
  for (const fn of listeners.get("started") ?? []) fn();
  for (const fn of listeners.get("layout") ?? []) fn();

  layout.format(
    { document: doc, writingMode: () => "horizontal-tb" } as unknown as Contents,
    undefined,
    "horizontal",
  );
  expect(formatCalls).toBe(1);
  expect(abs.style.getPropertyValue("position")).toBe("static");

  // Vertical prev across chapter boundary scrolls to last page (2280 - 760 = 1520).
  await manager.prev();
  expect(scrolls).toEqual([[0, 1520, true]]);

  // Vertical prev staying inside the same chapter does not overwrite scroll.
  crossBoundary = false;
  await manager.prev();
  expect(scrolls).toEqual([[0, 1520, true]]);

  unpatch();
  expect(listeners.get("started")?.size ?? 0).toBe(0);
  expect(listeners.get("layout")?.size ?? 0).toBe(0);
});
