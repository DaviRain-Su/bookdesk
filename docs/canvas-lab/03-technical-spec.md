# 技术规格

## 持久化

`CanvasLabData`：`boardId:string` 非空；`version:int64` 固定为 1；`documentJson:string` 是 JSON 对象；`updatedAt:int64` 由 Go 设置。JSON UTF-8 最大 8 MiB。

SQLite：`canvas_labs(board_id TEXT PRIMARY KEY, version INTEGER NOT NULL, document_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`。保存时通过 `INSERT ... SELECT ... WHERE EXISTS(whiteboards)` 防止已删除原画布被恢复。删除原画布时，在同一事务移除副本。

`Board.LoadLab(id) -> CanvasLabData|null`；`Board.SaveLab(data) -> error`。错误：`InvalidCanvasLab`（空 ID、错误版本、非法或过大 JSON），`CanvasLabSourceMissing`（原画布不存在）。未知版本不覆盖，也不作为新副本初始化。

前端 envelope：`{format:"bookdesk.canvas-lab", version:1, sourceBoardId:string, document:object, session:object|null, reading:Record<bookId,{cfi,spineIndex,percent,chapter}>, warnings:string[]}`。形状及绑定使用 SDK schema 迁移；外层版本由本项目验证。

## 转换

`LegacyCanvasSnapshot` 为 `{nodes:Node[], edges:Edge[], viewport:{x,y,zoom}}`。四类节点转换为 `bookdesk-book/note/image/character`，每个 shape 的 props 为 `{w:number,h:number,dataJson:string,legacyId:string}`。业务引用不被 shape ID 代替。数据先经 JSON 复制，并去掉临时 `reveal`。

稳定 ID 映射：旧节点 ID 加 `shape:bookdesk:` 前缀生成 SDK shape ID，边加 `shape:bookdesk-edge:` 前缀；原边创建 arrow 和两条 endpoint binding。重复节点、未知类型、非有限几何数据阻止导入；孤立边省略并显示警告。默认书卡 640×640，笔记 320×240，图片 320×260，人物 260×210；有效宽高保留。

React Flow 的 `screen=world*zoom+offset` 转为 tldraw 的 `screen=(world+cameraOffset)*z`，故 `camera={x:offset.x/zoom,y:offset.y/zoom,z:zoom}`。

## 状态与交互

普通画布 → 请求实验 → 等待原保存 → 原保存成功 → 加载已有副本或转换 → 编辑。原保存失败留在普通画布；副本读取或 schema 校验失败显示错误，不写入空文档。

原画布加载时按书籍 ID 补全全局阅读进度，再挂载书卡，避免重启后旧布局的 CFI 回写覆盖实验中的新进度。当前窗口的新进度优先于尚未完成防抖写入的数据库值。异步切换忽略过期请求。

编辑 → 保存中 → 已保存 / 失败保留待存内容并提示；失焦、退出前 flush。加载与挂载不保存空内容。原画布删除后忽略在途清理保存。

书卡双击进入固定阅读区，应用层稳定挂载 BookCard；完成阅读关闭。阅读区不跟随 camera，书卡可参与分组旋转。阅读键只在该阅读器拥有焦点时处理，输入及对话框优先。切换全屏保留读书路径。移动、分组、删除与文本编辑属于历史；阅读进度属于 envelope.reading，不修改形状历史。

常量集中在 `src/lib/canvasLab.ts` 和 Go CanvasLab 常量：格式、版本、默认尺寸、8 MiB 上限。原型保存防抖 500 ms。

## 边界

1. 空画布可创建空副本。
2. 重复节点 ID 拒绝转换。
3. 不支持的节点类型拒绝转换，不丢弃原数据。
4. 非有限坐标、非正缩放拒绝。
5. 孤立连线告警，不生成悬空 binding。
6. 完整保留书籍 ID、笔记/人物 ID、BookLocation、CFI 与本机图片地址。
7. 未来 envelope 版本只报错，不覆盖。
8. 损坏快照只报错，不覆盖。
9. 保存失败保留最新内容，可明确重试。
10. 原画布删除后不能重新建立副本。
11. 分组及撤销不能删除原业务实体。
12. 翻页后撤销移动仍保留新 CFI。
13. 切换画布或异步加载结束时忽略旧请求。
14. 文件和 URL 粘贴不调用默认远程上传/unfurl 服务；本机图片走现有选择器。
15. 正式包不加载 SDK，不改变已有构建授权边界。
