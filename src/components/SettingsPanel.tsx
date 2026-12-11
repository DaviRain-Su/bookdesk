import { useCallback, useEffect, useState } from "react";
import { Database, Download, ExternalLink, Image as ImageIcon, KeyRound, Plug, RefreshCw, Trash2, X } from "lucide-react";
import { Ai, Images, Library, type BackupInfo, type ImageStatus, type UpdateCheckResult } from "../mygo";

interface Props {
  open: boolean;
  onClose: () => void;
}

// 2026-11 现行 GPT Image 模型：Sunburst 出图精细，Flare 快。自定义模型直接填输入框。
const IMAGE_MODEL_PRESETS = [
  { id: "gpt-image-2.5-sunburst", label: "Sunburst" },
  { id: "gpt-image-2.5-flare", label: "Flare" },
] as const;

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatBackupTime(unixSeconds: number): string {
  if (!unixSeconds) return "";
  return new Date(unixSeconds * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface AgentCandidate {
  id: string;
  name: string;
  command: string;
  state: string;
  detail: string;
}

const OPENAI_PRESETS = [
  { id: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  { id: "lmstudio", label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
] as const;

type AiEngine = "acp" | "builtin" | "openai";

function asEngine(value: string): AiEngine {
  switch (value) {
    case "builtin":
    case "openai":
    case "acp":
      return value;
    default:
      return "acp";
  }
}

const normalizeCommand = (command: string) => command.trim().replace(/\s+/g, " ");

function warnsAboutPlainHTTPKey(base: string, hasKey: boolean, typedKey: string): boolean {
  if (!hasKey && !typedKey.trim()) return false;
  try {
    const url = new URL(base.trim());
    if (url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    return host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
  } catch {
    return false;
  }
}

// Pi 和 Codex 直接用自己的 CLI，每次提问启动一次，没有常驻进程。
const isNativeCommand = (command: string) => {
  const bin = command.trim().split(/\s+/)[0] ?? "";
  const base = bin.split(/[/\\]/).pop() ?? "";
  return base === "pi" || base === "codex";
};

export default function SettingsPanel({ open, onClose }: Props) {
  const [engine, setEngine] = useState<AiEngine>("acp");
  const [agentCommand, setAgentCommand] = useState("");
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentName, setAgentName] = useState("");
  const [agents, setAgents] = useState<AgentCandidate[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [hasKey, setHasKey] = useState(false);
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [imgStatus, setImgStatus] = useState<ImageStatus | null>(null);
  const [imgKeyInput, setImgKeyInput] = useState("");
  const [imgModel, setImgModel] = useState("");
  const [imgBaseUrl, setImgBaseUrl] = useState("");
  const [imgBusy, setImgBusy] = useState(false);
  const [imgTesting, setImgTesting] = useState(false);
  const [imgNotice, setImgNotice] = useState("");
  const [imgError, setImgError] = useState("");
  const [openAIModel, setOpenAIModel] = useState("");
  const [openAIBase, setOpenAIBase] = useState("");
  const [openAIKeyInput, setOpenAIKeyInput] = useState("");
  const [hasOpenAIKey, setHasOpenAIKey] = useState(false);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [maintBusy, setMaintBusy] = useState(false);
  const [maintNotice, setMaintNotice] = useState("");
  const [maintError, setMaintError] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);

  const refresh = useCallback(async () => {
    try {
      const status = await Ai.status();
      setEngine(asEngine(status.engine));
      setAgentCommand(status.agentCommand);
      setAgentRunning(status.agentRunning);
      setAgentName(status.agentName);
      setHasKey(status.hasKey);
      setModel(status.model);
      setBaseUrl(status.baseUrl);
      setOpenAIModel(status.openAIModel);
      setOpenAIBase(status.openAIBaseURL);
      setHasOpenAIKey(status.hasOpenAIKey);
    } catch (err) {
      setError(`读取设置失败：${errorText(err)}`);
    }
  }, []);

  const refreshImages = useCallback(async () => {
    try {
      const status = await Images.status();
      setImgStatus(status);
      setImgModel(status.model);
      setImgBaseUrl(status.baseUrl);
    } catch (err) {
      setImgError(`读取图片设置失败：${errorText(err)}`);
    }
  }, []);

  const refreshAgents = useCallback(async () => {
    setAgentsLoading(true);
    try {
      setAgents(await Ai.detectAgents());
    } catch (err) {
      setError(`检测本机 Agent 失败：${errorText(err)}`);
    } finally {
      setAgentsLoading(false);
    }
  }, []);

  const refreshBackups = useCallback(async () => {
    try {
      setBackups(await Library.listBackups());
    } catch (err) {
      setMaintError(`读取备份列表失败：${errorText(err)}`);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setKeyInput("");
    setOpenAIKeyInput("");
    setImgKeyInput("");
    setNotice("");
    setError("");
    setImgNotice("");
    setImgError("");
    setMaintNotice("");
    setMaintError("");
    setUpdateInfo(null);
    void refresh();
    void refreshAgents();
    void refreshImages();
    void refreshBackups();
  }, [open, refresh, refreshAgents, refreshImages, refreshBackups]);

  const backupNow = async () => {
    setMaintBusy(true);
    setMaintNotice("");
    setMaintError("");
    try {
      const info = await Library.backupNow();
      await refreshBackups();
      setMaintNotice(`已创建快照 ${info.name}（${formatBytes(info.size)}）。`);
    } catch (err) {
      setMaintError(`备份失败：${errorText(err)}`);
    } finally {
      setMaintBusy(false);
    }
  };

  const exportBackup = async (name: string) => {
    setMaintBusy(true);
    setMaintNotice("");
    setMaintError("");
    try {
      const res = await Library.exportBackup(name);
      if (!res.cancelled) {
        setMaintNotice("已导出数据库备份。");
      }
    } catch (err) {
      setMaintError(`导出失败：${errorText(err)}`);
    } finally {
      setMaintBusy(false);
    }
  };

  const checkUpdate = async () => {
    setCheckingUpdate(true);
    setMaintNotice("");
    setMaintError("");
    try {
      const res = await Library.checkUpdate();
      setUpdateInfo(res);
      if (!res.hasUpdate) {
        setMaintNotice(`当前已是最新版本（v${res.currentVersion}）。`);
      }
    } catch (err) {
      setMaintError(`检查更新失败：${errorText(err)}`);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const cleanupOrphanImages = async () => {
    setMaintBusy(true);
    setMaintNotice("");
    setMaintError("");
    try {
      const res = await Library.cleanupOrphanImages();
      if (res.removed === 0) {
        setMaintNotice("没有需要清理的未使用图片。");
      } else {
        setMaintNotice(`已清理 ${res.removed} 张未使用的图片，释放 ${formatBytes(res.freedBytes)}。`);
      }
    } catch (err) {
      setMaintError(`清理失败：${errorText(err)}`);
    } finally {
      setMaintBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (engine === "openai") {
        await Ai.setConfig(model.trim(), baseUrl.trim(), "openai", agentCommand.trim());
        await Ai.setOpenAIConfig(openAIModel.trim(), openAIBase.trim());
        const key = openAIKeyInput.trim();
        if (key) await Ai.setOpenAIKey(key);
      } else {
        const key = keyInput.trim();
        if (key) await Ai.setKey(key);
        await Ai.setConfig(model.trim(), baseUrl.trim(), engine, agentCommand.trim());
      }
      setKeyInput("");
      setOpenAIKeyInput("");
      await refresh();
      setNotice("已保存。");
    } catch (err) {
      setError(`保存失败：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await Ai.clearKey();
      await refresh();
      setNotice("已从系统钥匙串删除 API Key。");
    } catch (err) {
      setError(`删除失败：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const pickAgent = async (candidate: AgentCandidate) => {
    if (!candidate.command || busy || testing) return;
    setEngine("acp");
    setAgentCommand(candidate.command);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      // 点选即生效：切换 Agent 不用再点保存。
      await Ai.setConfig(model.trim(), baseUrl.trim(), "acp", candidate.command);
      await refresh();
      setNotice(`已切换到 ${candidate.name}，下次提问时生效。`);
    } catch (err) {
      setError(`切换失败：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const testAgent = async () => {
    setTesting(true);
    setError("");
    setNotice("");
    try {
      // 先保存当前输入框中的命令，保证「检测」测的是用户刚编辑的内容。
      const cmd = agentCommand.trim();
      if (cmd) {
        await Ai.setConfig(model.trim(), baseUrl.trim(), "acp", cmd);
      }
      const result = await Ai.testAgent();
      if (result.ok) {
        setNotice(`已连上外部 Agent${result.name ? `：${result.name}` : ""}。`);
      } else {
        setError(result.message);
      }
      await refresh();
    } catch (err) {
      setError(`检测失败：${errorText(err)}`);
    } finally {
      setTesting(false);
    }
  };

  // HTTP 通道（内置 API / OpenAI 兼容）的测连接：先保存当前输入，
  // 保证测的是刚编辑的内容。外部 Agent 走下面的 testAgent。
  const testConnection = async () => {
    setTesting(true);
    setError("");
    setNotice("");
    try {
      if (engine === "openai") {
        await Ai.setOpenAIConfig(openAIModel.trim(), openAIBase.trim());
        const key = openAIKeyInput.trim();
        if (key) await Ai.setOpenAIKey(key);
      } else {
        if (keyInput.trim()) await Ai.setKey(keyInput.trim());
        await Ai.setConfig(model.trim(), baseUrl.trim(), engine, agentCommand.trim());
      }
      const result = await Ai.testConnection();
      if (result.ok) {
        setNotice("已连上，模型回复正常。");
      } else {
        setError(result.message);
      }
    } catch (err) {
      setError(`检测失败：${errorText(err)}`);
    } finally {
      setTesting(false);
    }
  };

  const stopAgent = async () => {
    setBusy(true);
    try {
      await Ai.stopAgent();
      await refresh();
      setNotice("已停止外部 Agent。");
    } catch (err) {
      setError(`停止失败：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // 生成图片的设置各自立即保存，不和上面 AI 引擎的「保存」按钮混在一起。
  const saveImageKey = async () => {
    setImgBusy(true);
    setImgNotice("");
    setImgError("");
    try {
      const key = imgKeyInput.trim();
      if (key) await Images.setKey(key);
      setImgKeyInput("");
      await refreshImages();
      setImgNotice("已保存 OpenAI API Key。");
    } catch (err) {
      setImgError(`保存失败：${errorText(err)}`);
    } finally {
      setImgBusy(false);
    }
  };

  const clearImageKey = async () => {
    setImgBusy(true);
    setImgNotice("");
    setImgError("");
    try {
      await Images.clearKey();
      await refreshImages();
      setImgNotice("已从系统钥匙串删除 OpenAI API Key。");
    } catch (err) {
      setImgError(`删除失败：${errorText(err)}`);
    } finally {
      setImgBusy(false);
    }
  };

  const saveImageConfig = async () => {
    setImgBusy(true);
    setImgNotice("");
    setImgError("");
    try {
      await Images.setConfig(imgModel.trim(), imgBaseUrl.trim());
      await refreshImages();
      setImgNotice("已保存图片模型设置。");
    } catch (err) {
      setImgError(`保存失败：${errorText(err)}`);
    } finally {
      setImgBusy(false);
    }
  };

  const testImageConnection = async () => {
    setImgTesting(true);
    setImgNotice("");
    setImgError("");
    try {
      const result = await Images.testConnection();
      if (result.ok) {
        setImgNotice(result.message);
      } else {
        setImgError(result.message);
      }
      await refreshImages();
    } catch (err) {
      setImgError(`检测失败：${errorText(err)}`);
    } finally {
      setImgTesting(false);
    }
  };

  return (
    <>
      <div
        className={`drawer-backdrop ${open ? "is-open" : ""}`}
        onClick={onClose}
        aria-hidden
      />
      <aside className={`drawer settings-drawer ${open ? "is-open" : ""}`} aria-hidden={!open} inert={!open}>
        <header className="drawer-head">
          <div>
            <h2>设置</h2>
            <span className="drawer-sub">AI 只做配角，Key 只存在本机</span>
          </div>
          <div className="drawer-actions">
            <button className="icon-button" onClick={onClose} title="关闭">
              <X size={17} />
            </button>
          </div>
        </header>

        <div className="drawer-body settings-body">
          <section className="settings-section">
            <div className="settings-label">
              <span>AI 引擎</span>
            </div>
            <div className="settings-seg">
              <button
                className={engine === "acp" ? "is-active" : ""}
                onClick={() => setEngine("acp")}
              >
                外部 Agent（ACP）
              </button>
              <button
                className={engine === "builtin" ? "is-active" : ""}
                onClick={() => setEngine("builtin")}
              >
                内置 API
              </button>
              <button
                className={engine === "openai" ? "is-active" : ""}
                onClick={() => setEngine("openai")}
              >
                OpenAI 兼容
              </button>
            </div>
            <p className="settings-hint">
              角色对话和查词交给本机已安装的 Agent：Pi、Codex 用它们自己的 CLI，
              其他 Agent 走 ACP（Agent Client Protocol）。内置 API 走 Anthropic。
              OpenAI 兼容可以接本机 Ollama、LM Studio，或任何 chat/completions 服务。
            </p>
          </section>

          {engine === "acp" ? (
            <section className="settings-section">
              <div className="settings-label">
                <Plug size={14} />
                <span>外部 Agent</span>
                <span className={`settings-badge ${agentRunning || isNativeCommand(agentCommand) ? "is-on" : ""}`}>
                  {isNativeCommand(agentCommand)
                    ? "按需启动"
                    : agentRunning
                      ? `运行中${agentName ? `：${agentName}` : ""}`
                      : "未启动"}
                </span>
              </div>
              {agentsLoading ? (
                <p className="settings-hint">正在检测本机安装的 Agent…</p>
              ) : (
                <div className="agent-list">
                  {agents.map((agent) => {
                    const selectable = agent.command.length > 0;
                    const isSelected =
                      selectable &&
                      normalizeCommand(agent.command) === normalizeCommand(agentCommand);
                    return (
                      <button
                        key={agent.id}
                        className={`agent-row ${isSelected ? "is-selected" : ""} ${
                          selectable ? "" : "is-missing"
                        }`}
                        disabled={!selectable || busy || testing}
                        onClick={() => void pickAgent(agent)}
                        title={selectable ? agent.command : agent.detail}
                      >
                        <span className="agent-dot" />
                        <span className="agent-text">
                          <span className="agent-name">{agent.name}</span>
                          <span className="agent-cmd">{agent.command || agent.detail}</span>
                        </span>
                        <span className={`agent-state is-${agent.state}`}>
                          {agent.state === "installed"
                            ? "已安装"
                            : agent.state === "adapter"
                              ? "需适配器"
                              : agent.state === "download"
                                ? "需下载"
                                : "未安装"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <p className="settings-hint">
                点一个就能切换，不用输命令。列表来自本机检测：PATH 里有可执行文件的直接可用。
                Pi 和 Codex 直接用它们自己的 CLI（原生协议，按需启动，不需要适配器）；
                其他 Agent 走 ACP，标「需适配器」表示 CLI 已装、由 npx 拉取官方适配器，
                标「需下载」的也是第一次运行时由 npx 拉取。没有列出来的 Agent 可以在下面填自定义命令。
              </p>
              <input
                className="settings-input"
                value={agentCommand}
                placeholder="自定义命令，例如 npx -y @agentclientprotocol/claude-agent-acp"
                spellCheck={false}
                onChange={(event) => setAgentCommand(event.target.value)}
              />
              <p className="settings-hint">
                自定义命令在登录 shell 里执行，所以 npx、agent 这些命令能找到；改完点保存。
                Agent 的工作目录是数据目录下空的 agent/，它拿不到你的书文件。
              </p>
              <div className="settings-inline-actions">
                <button className="text-button" onClick={() => void testAgent()} disabled={testing || busy}>
                  {testing ? "正在连接…" : "检测连接"}
                </button>
                <button
                  className="text-button"
                  onClick={() => void refreshAgents()}
                  disabled={agentsLoading || busy}
                >
                  {agentsLoading ? "检测中…" : "重新检测"}
                </button>
                {agentRunning && !isNativeCommand(agentCommand) ? (
                  <button className="text-button is-danger-text" onClick={() => void stopAgent()} disabled={busy}>
                    停止 Agent
                  </button>
                ) : null}
              </div>
              <p className="settings-hint">
                Agent 第一次运行前要先在它自己的终端里登录（例如先运行一次 <code>pi</code>）。
                Agent 的 Key 由它自己管理，不经过这个应用。
              </p>
            </section>
          ) : null}

          {engine === "builtin" ? (
            <>
              <section className="settings-section">
                <div className="settings-label">
                  <KeyRound size={14} />
                  <span>Anthropic API Key</span>
                  <span className={`settings-badge ${hasKey ? "is-on" : ""}`}>
                    {hasKey ? "已保存" : "未配置"}
                  </span>
                </div>
                <input
                  className="settings-input"
                  type="password"
                  value={keyInput}
                  placeholder={hasKey ? "已存在系统钥匙串，输入新的可替换" : "sk-ant-…"}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setKeyInput(event.target.value)}
                />
                <p className="settings-hint">
                  Key 用 mygo 的 Secrets 存进 macOS 钥匙串，不写进数据库，也不进仓库。
                </p>
                {hasKey ? (
                  <button className="text-button is-danger-text" onClick={() => void clearKey()} disabled={busy}>
                    从钥匙串删除 Key
                  </button>
                ) : null}
              </section>

              <section className="settings-section">
                <div className="settings-label">
                  <span>模型</span>
                </div>
                <input
                  className="settings-input"
                  value={model}
                  placeholder="claude-opus-5-5"
                  spellCheck={false}
                  onChange={(event) => setModel(event.target.value)}
                />
                <p className="settings-hint">默认 claude-opus-5-5。用别的模型时填完整模型 ID。</p>
              </section>

              <section className="settings-section">
                <div className="settings-label">
                  <span>API 地址</span>
                </div>
                <input
                  className="settings-input"
                  value={baseUrl}
                  placeholder="https://api.anthropic.com"
                  spellCheck={false}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
                <p className="settings-hint">留空即用官方地址。请求从本机直接发出，不经过任何中转服务。</p>
              </section>

              <section className="settings-section">
                <button className="text-button" onClick={() => void testConnection()} disabled={testing}>
                  {testing ? "正在连接…" : "测试连接"}
                </button>
              </section>
            </>
          ) : null}

          {engine === "openai" ? (
            <>
              <section className="settings-section">
                <div className="settings-label">
                  <span>服务</span>
                </div>
                <div className="settings-seg">
                  {OPENAI_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      className={openAIBase === preset.baseUrl ? "is-active" : ""}
                      onClick={() => setOpenAIBase(preset.baseUrl)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <input
                  className="settings-input"
                  value={openAIBase}
                  placeholder="http://127.0.0.1:11434/v1"
                  spellCheck={false}
                  onChange={(event) => setOpenAIBase(event.target.value)}
                />
                <p className="settings-hint">
                  填服务的 /v1 根地址。Ollama 默认 http://127.0.0.1:11434/v1，LM Studio 默认
                  http://127.0.0.1:1234/v1。
                </p>
                <input
                  className="settings-input"
                  value={openAIModel}
                  placeholder="模型名，例如 llama3.2"
                  spellCheck={false}
                  onChange={(event) => setOpenAIModel(event.target.value)}
                />
                <p className="settings-hint">填本地已经拉取的模型名，或服务商要求的模型 ID。</p>
              </section>
              <section className="settings-section">
                <div className="settings-label">
                  <KeyRound size={14} />
                  <span>API Key</span>
                  <span className={`settings-badge ${hasOpenAIKey ? "is-on" : ""}`}>
                    {hasOpenAIKey ? "已保存" : "可不填"}
                  </span>
                </div>
                <input
                  className="settings-input"
                  type="password"
                  value={openAIKeyInput}
                  placeholder={hasOpenAIKey ? "已存在系统钥匙串，输入新的可替换" : "本地服务可以留空"}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setOpenAIKeyInput(event.target.value)}
                />
                <p className="settings-hint">
                  Key 用 mygo 的 Secrets 存进系统钥匙串。Ollama 和 LM Studio 不用填。
                </p>
                {warnsAboutPlainHTTPKey(openAIBase, hasOpenAIKey, openAIKeyInput) ? (
                  <p className="settings-hint">
                    这个地址是非本机的 http。Key 会明文发送，应用会拒绝带上它。请改用 https，或去掉 Key。
                  </p>
                ) : null}
                {hasOpenAIKey ? (
                  <button
                    className="text-button is-danger-text"
                    onClick={() => {
                      setBusy(true);
                      setError("");
                      setNotice("");
                      void Ai.clearOpenAIKey()
                        .then(async () => {
                          await refresh();
                          setNotice("已从系统钥匙串删除 OpenAI 兼容通道的 Key。");
                        })
                        .catch((err: unknown) => setError(`删除失败：${errorText(err)}`))
                        .finally(() => setBusy(false));
                    }}
                    disabled={busy}
                  >
                    从钥匙串删除 Key
                  </button>
                ) : null}
              </section>

              <section className="settings-section">
                <button className="text-button" onClick={() => void testConnection()} disabled={testing}>
                  {testing ? "正在连接…" : "测试连接"}
                </button>
              </section>
            </>
          ) : null}

          <section className="settings-section">
            <div className="settings-label">
              <ImageIcon size={14} />
              <span>生成图片</span>
              <span className={`settings-badge ${imgStatus?.hasKey ? "is-on" : ""}`}>
                {imgStatus?.hasKey ? "Key 已保存" : "未配置"}
              </span>
            </div>
            <input
              className="settings-input"
              type="password"
              value={imgKeyInput}
              placeholder={imgStatus?.hasKey ? "已存在系统钥匙串，输入新的可替换" : "sk-…"}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setImgKeyInput(event.target.value)}
            />
            <div className="settings-inline-actions">
              <button
                className="text-button"
                onClick={() => void saveImageKey()}
                disabled={imgBusy || !imgKeyInput.trim()}
              >
                保存 Key
              </button>
              <button
                className="text-button"
                onClick={() => void testImageConnection()}
                disabled={imgTesting || imgBusy}
              >
                {imgTesting ? "正在检测…" : "检测连接"}
              </button>
              {imgStatus?.hasKey ? (
                <button className="text-button is-danger-text" onClick={() => void clearImageKey()} disabled={imgBusy}>
                  删除 Key
                </button>
              ) : null}
            </div>
            <p className="settings-hint">
              生图用 OpenAI 的 GPT Image，请求从本机直连。首次使用前可能要在 OpenAI 后台完成组织验证。
            </p>

            <div className="settings-seg">
              {IMAGE_MODEL_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  className={imgModel === preset.id ? "is-active" : ""}
                  onClick={() => setImgModel(preset.id)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <input
              className="settings-input"
              value={imgModel}
              placeholder="gpt-image-2.5-sunburst"
              spellCheck={false}
              onChange={(event) => setImgModel(event.target.value)}
            />
            <p className="settings-hint">Sunburst 出图更精细，Flare 更快。用别的模型时填完整模型 ID。</p>

            <input
              className="settings-input"
              value={imgBaseUrl}
              placeholder="https://api.openai.com/v1"
              spellCheck={false}
              onChange={(event) => setImgBaseUrl(event.target.value)}
            />
            <p className="settings-hint">API 地址留空即用官方地址。改完点保存。</p>
            <button className="text-button" onClick={() => void saveImageConfig()} disabled={imgBusy}>
              保存图片设置
            </button>
            {imgNotice ? <div className="settings-notice">{imgNotice}</div> : null}
            {imgError ? <div className="settings-notice is-error">{imgError}</div> : null}
          </section>

          <section className="settings-section">
            <div className="settings-label">
              <span>发送范围</span>
            </div>
            <p className="settings-hint is-strong">
              关闭「允许后续章节」时，发给模型的是本章从开头到当前这一页为止的文字，外加选中的内容和之前章节里的相关片段，不会带上这一页之后的正文。
              这保证后文不会发出去，不能保证模型不记得名著的情节。
            </p>
          </section>

          <section className="settings-section">
            <div className="settings-label">
              <Database size={14} />
              <span>数据与维护</span>
            </div>
            <p className="settings-hint">
              每次启动会自动快照数据库并保留最近 5 份。换机或大幅整理前可以手动备份并导出；清理图片只会删除画布和卡片不再引用的文件。
            </p>
            <div className="settings-inline-actions">
              <button className="text-button" onClick={() => void backupNow()} disabled={maintBusy}>
                立即备份
              </button>
              <button className="text-button" onClick={() => void cleanupOrphanImages()} disabled={maintBusy}>
                <Trash2 size={13} />
                清理未使用图片
              </button>
              <button className="text-button" onClick={() => void checkUpdate()} disabled={checkingUpdate}>
                <RefreshCw size={13} className={checkingUpdate ? "spin" : ""} />
                {checkingUpdate ? "检查中…" : "检查更新"}
              </button>
            </div>
            {updateInfo?.hasUpdate ? (
              <div className="settings-update-card">
                <div className="settings-update-head">
                  <strong>发现新版本 v{updateInfo.latestVersion}</strong>
                  <span>当前 v{updateInfo.currentVersion}</span>
                </div>
                {updateInfo.releaseNotes ? (
                  <p className="settings-update-notes">{updateInfo.releaseNotes}</p>
                ) : null}
                <div className="settings-inline-actions">
                  {/^https:\/\//i.test(updateInfo.releaseUrl) ? (
                    <a
                      className="text-button"
                      href={updateInfo.releaseUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ExternalLink size={13} />
                      打开下载页
                    </a>
                  ) : null}
                  <button
                    className="text-button"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(updateInfo.releaseUrl)
                        .then(() => setMaintNotice("已复制发布页链接。"))
                        .catch(() => {});
                    }}
                  >
                    复制链接
                  </button>
                </div>
              </div>
            ) : null}
            {backups.length > 0 ? (
              <div className="settings-backup-list">
                {backups.map((b) => (
                  <div key={b.name} className="settings-backup-row">
                    <div className="settings-backup-meta">
                      <span className="settings-backup-name">{b.name}</span>
                      <span className="settings-backup-sub">
                        {formatBackupTime(b.modTime)} · {formatBytes(b.size)}
                      </span>
                    </div>
                    <button
                      className="text-button"
                      onClick={() => void exportBackup(b.name)}
                      disabled={maintBusy}
                      title="导出这份 .db 快照"
                    >
                      <Download size={13} />
                      导出
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="settings-hint">还没有启动备份记录。</p>
            )}
            {maintNotice ? <div className="settings-notice">{maintNotice}</div> : null}
            {maintError ? <div className="settings-notice is-error">{maintError}</div> : null}
          </section>

          {notice ? <div className="settings-notice">{notice}</div> : null}
          {error ? <div className="settings-notice is-error">{error}</div> : null}

          <div className="settings-actions">
            <button className="primary-button" onClick={() => void save()} disabled={busy}>
              保存
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
