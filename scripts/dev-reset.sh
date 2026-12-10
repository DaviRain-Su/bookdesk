#!/bin/sh
# dev 排障：书桌 Dev 打不开书时的硬重置。
# 用法：scripts/dev-reset.sh

pkill -f '书桌 Dev.app' 2>/dev/null
sleep 1
echo "书桌 Dev 已停止。"
echo ""
echo "重启 dev：bun run dev"
echo ""
echo "如果重启后所有书都打不开（12 秒超时），多半是上一次强杀 app 留下的"
echo "WebKit XPC 僵尸会话。先清掉它们再启动 dev（会断掉正在用的浏览器标签页，"
echo "重启浏览器即可恢复）："
echo ""
echo "  pkill -f 'WebKit.WebContent|WebKit.GPU|WebKit.Networking'"
echo "  bun run dev"
