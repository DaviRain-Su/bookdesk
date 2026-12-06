// EPUB 隐私回归的外部资源对照源：bun tests/serve-tracking.ts
Bun.serve({
  hostname: "127.0.0.1",
  port: 5174,
  fetch(request) {
    if (new URL(request.url).pathname === "/tracking.png") {
      return new Response(Bun.file(new URL("./tracking.png", import.meta.url)));
    }
    return new Response("not found", { status: 404 });
  },
});

console.log("EPUB 隐私回归资源源：http://127.0.0.1:5174/tracking.png");
