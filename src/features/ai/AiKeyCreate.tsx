import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../../shared/api";
import { describeError } from "../../shared/errors";
import { Message } from "../../shared/components/Message";
import { remoteMcpUrl } from "./remoteMcpUrl";

const options = [
  ["progress:read", "查询团队工作进展"],
  ["drafts:write", "读写本人日报草稿"],
  ["diaries:submit", "提交本人日报"],
  ["tasks:write", "创建任务和更新任务状态"],
  ["shares:manage", "创建和关闭本人公开链接"],
] as const;
const advancedDescriptions: Record<string, string> = {
  "diaries:submit": "正式提交本人日报，并更新关联项目的公开进展。",
  "tasks:write": "创建任务或更新状态，可能改变公开任务列表。",
  "shares:manage": "创建或关闭本人公开链接，让持链接者查看所选范围。",
};

export function AiKeyCreate({
  qoder = false,
  reloadConnections,
  connections,
  replacement,
  onRevokeOld,
  onRevoke,
  revoking = false,
  onClose,
}: {
  qoder?: boolean;
  reloadConnections: () => Promise<unknown>;
  connections: Array<{
    id: string;
    name: string | null;
    scopes: string[];
    createdAt: number;
    lastUsedAt: number;
    lastReadSucceededAt: number | null;
    revokedAt: number | null;
  }>;
  onRevoke?: (id: string) => Promise<unknown>;
  revoking?: boolean;
  onClose?: () => void;
  replacement?: {
    id: string;
    name: string | null;
    scopes: string[];
    revokedAt: number | null;
  };
  onRevokeOld?: (id: string) => Promise<unknown>;
}) {
  const clientName = qoder ? "Qoder" : "Codex";
  const keyType = qoder ? "Qoder" : "Node";
  const [name, setName] = useState(
    replacement
      ? `${replacement.name ?? "Node 连接"}（新）`
      : qoder
        ? "我的 Qoder"
        : "我的 Node 客户端",
  );
  const [scopes, setScopes] = useState<string[]>([
    ...(replacement
      ? [...new Set(["progress:read", ...replacement.scopes])]
      : ["progress:read", "drafts:write"]),
  ]);
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [keyId, setKeyId] = useState("");
  const saveHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (keyId) saveHeading.current?.focus();
  }, [keyId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [clipboardError, setClipboardError] = useState(false);
  const [configurationFeedback, setConfigurationFeedback] = useState("");
  const [configurationError, setConfigurationError] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [checked, setChecked] = useState(false);
  const [keyStateLoaded, setKeyStateLoaded] = useState(false);
  const [packagePath, setPackagePath] = useState("");
  const [keyFilePath, setKeyFilePath] = useState("");
  const normalizedKeyFilePath = keyFilePath.trim().replaceAll("\\", "/");
  const validKeyFilePath = /^(?:[a-z]:\/|\/)/i.test(normalizedKeyFilePath);
  const [serviceAddress, setServiceAddress] = useState(
    `${window.location.origin}/mcp`,
  );
  const targetUrl = remoteMcpUrl(serviceAddress);
  const differentOrigin =
    targetUrl !== null && new URL(targetUrl).origin !== window.location.origin;
  const current = connections.find((connection) => connection.id === keyId);
  const revoked = current?.revokedAt != null;
  const missing = Boolean(keyId && keyStateLoaded && !current && !busy);
  const inactive = revoked || missing;
  const connected =
    current?.revokedAt === null && current.lastReadSucceededAt !== null;
  const status = revoked
    ? "已撤销"
    : missing
      ? "连接不存在"
      : connected
        ? "已连接"
        : "待测试";
  const inactiveMessage = revoked
    ? "这个 Key 已撤销。请返回连接管理重新创建连接；旧 Key 不会自动撤销。"
    : "连接不存在。请返回连接管理重新创建连接；旧 Key 不会自动撤销。";
  const packageFile = packagePath.trim().replaceAll("\\", "/");
  const pathError =
    qoder && !/^(?:[a-z]:\/|\/)(?:.*\/)?daily-flow-mcp\.mjs$/i.test(packageFile)
      ? "请填写 daily-flow-mcp.mjs 的绝对路径。"
      : !packageFile
        ? "请先填写本地包路径。"
        : "";
  const configuration = qoder
    ? JSON.stringify(
        {
          mcpServers: {
            daily_flow: {
              command: "node",
              args: [packageFile],
              env: {
                DAILY_FLOW_URL: targetUrl,
                DAILY_FLOW_API_KEY_FILE: normalizedKeyFilePath,
              },
            },
          },
        },
        null,
        2,
      )
    : [
        "[mcp_servers.daily_flow_node]",
        'command = "cmd"',
        `args = ${JSON.stringify(["/c", "npx", "--yes", `--package=${packageFile}`, "daily-flow-mcp"])}`,
        "",
        "[mcp_servers.daily_flow_node.env]",
        `DAILY_FLOW_URL = ${JSON.stringify(targetUrl)}`,
        `DAILY_FLOW_API_KEY_FILE = ${JSON.stringify(normalizedKeyFilePath)}`,
      ].join("\n");
  async function create() {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ key: string; id: string }>("/ai/keys", {
        clientId: qoder ? "daily-flow-qoder" : "daily-flow-node",
        name,
        scopes,
      });
      setKey(result.key);
      setKeyId(result.id);
      await reloadConnections();
      setKeyStateLoaded(true);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy(value: string, label: string) {
    setFeedback("");
    setClipboardError(false);
    setConfigurationFeedback("");
    setConfigurationError(false);
    try {
      await navigator.clipboard.writeText(value);
      if (label === "Key") setFeedback("已复制Key。");
      else setConfigurationFeedback(`已复制${label}。`);
    } catch {
      if (label === "Key") {
        setClipboardError(true);
        setShowKey(true);
        setFeedback("无法自动复制，已展开 Key 正文，请手动选中复制。");
      } else {
        setConfigurationError(true);
        setConfigurationFeedback(`无法自动复制，请选中${label}手动复制。`);
      }
    }
  }
  async function check() {
    setChecking(true);
    setCheckError("");
    setChecked(false);
    try {
      await reloadConnections();
      setKeyStateLoaded(true);
      setChecked(true);
    } catch (e) {
      setCheckError(
        `检查失败：${describeError(e)} 当前显示上次查询状态；请检查网络后重试。现有 Key 不会自动撤销。`,
      );
    } finally {
      setChecking(false);
    }
  }
  function scopeOption([scope, label]: (typeof options)[number]) {
    return (
      <label key={scope} className="ai-scope-option">
        <input
          type="checkbox"
          checked={scopes.includes(scope)}
          disabled={scope === "progress:read"}
          onChange={(event) =>
            setScopes((current) =>
              event.target.checked
                ? [...current, scope]
                : current.filter((value) => value !== scope),
            )
          }
        />
        <span>
          {label}
          {advancedDescriptions[scope] && (
            <small className="field-hint">{advancedDescriptions[scope]}</small>
          )}
        </span>
      </label>
    );
  }
  return (
    <section
      className="ai-connection-guide ai-key-setup"
      aria-label={`${replacement ? "更换 " : ""}${keyType} 授权 Key`}
    >
      {onClose && (
        <button className="secondary" onClick={onClose}>
          返回连接管理
        </button>
      )}
      <h2>
        {keyId
          ? (current?.name ?? name)
          : qoder
            ? "连接 Qoder"
            : "通过 Node 连接"}
      </h2>
      {(current || missing) && (
        <div className="ai-connection-info">
          <div className="ai-connection-primary">
            <span className="ai-connection-type">{keyType} · 授权 Key</span>
            <span className="ai-connection-status" data-status={status}>
              {status}
            </span>
          </div>
          {current && (
            <>
              <p>
                {current.scopes
                  .map(
                    (scope) =>
                      options.find(([value]) => value === scope)?.[1] ?? scope,
                  )
                  .join(" · ")}
              </p>
              <p>
                最近成功查询：
                {current.lastReadSucceededAt === null
                  ? "暂无"
                  : new Date(current.lastReadSucceededAt).toLocaleString(
                      "zh-CN",
                    )}
              </p>
              <p>
                创建：{new Date(current.createdAt).toLocaleString("zh-CN")} ·
                最近活动：{new Date(current.lastUsedAt).toLocaleString("zh-CN")}
              </p>
            </>
          )}
        </div>
      )}
      <Message error>{error}</Message>
      {replacement && (
        <p>
          旧连接：{replacement.name ?? "未命名"} · 当前能力：
          {replacement.scopes
            .map(
              (scope) =>
                options.find(([value]) => value === scope)?.[1] ?? scope,
            )
            .join(" · ")}
          。这里签发新 Key，不修改旧 Key。
          {replacement.revokedAt === null &&
            "新 Key 测试成功前，旧 Key 仍可使用。"}
        </p>
      )}
      {keyId ? (
        <div className="ai-key-regions">
          <section className="ai-key-region" aria-labelledby="ai-save-key">
            <h3 id="ai-save-key" ref={saveHeading} tabIndex={-1}>
              保存密钥
            </h3>
            <p>
              Key
              默认隐藏，以你的身份访问，直到撤销。关闭、刷新或离开本页后无法再次取回，
              请先保存；需要重新配置时更换 Key。
            </p>
            <p className="ai-setup-hint">
              请自行复制 Key，用本地编辑器保存为仓库外的 UTF-8
              纯文本文件，文件只含
              Key。不要把密钥发给模型、粘贴到命令中或写入日志。
            </p>
            <details>
              <summary>密钥保管说明</summary>
              <p>
                文件应仅供本人访问，不要放入仓库或共享目录；拥有文件读取权限的工具仍能读取密钥。此网页不会创建或读取你的本地文件。服务端只保存凭证摘要，因此不提供正文回看；忘记或泄露时创建新
                Key，验证后再撤销旧 Key。
              </p>
            </details>
            {showKey && (
              <label>
                授权 Key
                <textarea readOnly value={key} rows={2} spellCheck={false} />
              </label>
            )}
            <div className="ai-setup-actions">
              <button
                className="secondary"
                aria-expanded={showKey}
                onClick={() => setShowKey((value) => !value)}
              >
                {showKey ? "隐藏 Key 正文" : "显示 Key"}
              </button>
              <button
                className="secondary"
                onClick={() => void copy(key, "Key")}
              >
                复制 Key
              </button>
              <button
                className="secondary"
                onClick={() => {
                  setShowKey(false);
                  setKey("");
                  setFeedback("");
                }}
              >
                我已保存，隐藏 Key
              </button>
            </div>
            <Message error={clipboardError}>{feedback}</Message>
          </section>
          <section
            className="ai-key-region"
            aria-labelledby="ai-client-configuration"
          >
            <h3 id="ai-client-configuration">客户端配置</h3>
            <p>
              下面的 {clientName} 配置包含服务地址和文件路径，不包含密钥正文。
            </p>
            <label>
              服务地址
              <input
                value={serviceAddress}
                onChange={(event) => setServiceAddress(event.target.value)}
                placeholder="https://你的日序站点/mcp"
                spellCheck={false}
                aria-invalid={targetUrl === null}
              />
            </label>
            <p className="field-hint">
              填写 {clientName} 所在电脑能访问的日序地址或 /mcp 地址。
              {clientName} 启动本地 Node 包，通过 <code>DAILY_FLOW_URL</code>{" "}
              连接此地址。
            </p>
            {targetUrl === null && (
              <p className="field-hint" role="alert">
                请填写 HTTPS 日序地址或 /mcp 地址；仅本机地址可使用
                HTTP，不能包含账号、查询参数或片段。
              </p>
            )}
            {differentOrigin && (
              <p className="field-hint">
                请确认这是当前日序服务的可访问地址。授权 Key
                会发送到此地址，其他服务不能使用这个 Key。
              </p>
            )}
            <div className="ai-setup-fields">
              <label>
                {qoder ? "Node 入口文件路径" : "本地包路径"}
                <input
                  value={packagePath}
                  onChange={(event) => setPackagePath(event.target.value)}
                  placeholder={
                    qoder
                      ? "C:/tools/node_modules/daily-flow-mcp/bin/daily-flow-mcp.mjs"
                      : "C:/tools/daily-flow-mcp-0.1.0.tgz"
                  }
                  spellCheck={false}
                />
              </label>
              <label>
                密钥文件路径
                <input
                  value={keyFilePath}
                  onChange={(event) => setKeyFilePath(event.target.value)}
                  placeholder="C:/Users/你的用户名/.daily-flow/member.key"
                  spellCheck={false}
                  aria-invalid={keyFilePath.length > 0 && !validKeyFilePath}
                  aria-describedby="ai-key-file-hint"
                />
              </label>
            </div>
            <p className="field-hint" id="ai-key-file-hint">
              填写已保存密钥文件的绝对路径，不要填写 Key 本身。路径中的 ~
              和环境变量不会展开。
            </p>
            {keyFilePath.length > 0 && !validKeyFilePath && (
              <p className="field-hint" role="alert">
                请填写密钥文件的绝对路径。
              </p>
            )}
            {qoder ? (
              <p>
                打开 Qoder IDE Settings → MCP → My Servers → Add，将下方的
                daily_flow 条目合并到 mcpServers，保存后启用连接。
              </p>
            ) : (
              <p>
                在 Windows 的 Codex 用户级配置{" "}
                <code>%USERPROFILE%\.codex\config.toml</code>
                {replacement
                  ? " 中用下面的片段替换原 daily_flow_node 配置，避免保留两个同名区块；然后重启 Codex。"
                  : " 末尾粘贴下面的片段，再重启 Codex。"}
              </p>
            )}
            <p className="ai-setup-hint">
              请移除原配置中的
              DAILY_FLOW_API_KEY，并确认启动环境中也未同时设置它；两个密钥来源同时存在时会拒绝启动。
            </p>
            <details>
              <summary>获取 Node 包与密钥来源说明</summary>
              {qoder ? (
                <p>
                  在运行 Qoder 的电脑上安装 Node.js 22
                  或更高版本。在本地工具目录运行{" "}
                  <code>npm install "日序管理员提供的 tgz 文件绝对路径"</code>
                  ，再填写该目录下{" "}
                  <code>
                    node_modules/daily-flow-mcp/bin/daily-flow-mcp.mjs
                  </code>{" "}
                  的绝对路径。
                </p>
              ) : (
                <p>
                  从管理员处获取支持密钥文件引用的新版{" "}
                  <code>daily-flow-mcp-0.1.0.tgz</code>
                  ，放在本机并填写绝对路径。首次启动可能需要联网获取依赖。仍支持环境变量来源，但与文件来源只能选一个。保留原
                  Key 不会影响授权；若曾发到聊天或日志中，请换新 Key。
                </p>
              )}
            </details>
            <label htmlFor="node-mcp-configuration">{clientName} 配置</label>
            <textarea
              id="node-mcp-configuration"
              readOnly
              value={
                pathError
                  ? pathError
                  : targetUrl === null
                    ? "请先填写有效的服务地址。"
                    : !validKeyFilePath
                      ? "请先填写密钥文件的绝对路径。"
                      : configuration
              }
              rows={8}
              spellCheck={false}
            />
            <button
              className="primary"
              disabled={!!pathError || targetUrl === null || !validKeyFilePath}
              onClick={() => void copy(configuration, `${clientName} 配置`)}
            >
              复制 {clientName} 配置
            </button>
            <Message error={configurationError}>
              {configurationFeedback}
            </Message>
          </section>
          <section
            className="ai-key-region"
            aria-labelledby="ai-check-connection"
          >
            <h3 id="ai-check-connection">连接检查</h3>
            <p>
              {qoder ? (
                "在 Qoder 的 Agent 对话中，请它使用日序工具列出项目。"
              ) : (
                <>
                  在 Codex 输入 <code>/mcp</code> 确认连接，再请 Codex
                  使用日序工具列出项目。
                </>
              )}
              这是只读测试，不会修改工作数据。
            </p>
            <p>
              {inactive
                ? inactiveMessage
                : connected
                  ? "已连接：这个 Key 已完成一次只读查询。"
                  : "待测试：完成列出项目后，点击下方按钮检查结果。即使项目为空也算成功。"}
            </p>
            <p className="field-hint">
              显示或复制 Key、启动、鉴权与工具发现不算连接成功。
            </p>
            <button
              className="secondary"
              disabled={checking}
              onClick={() => void check()}
            >
              {checking ? "正在检查…" : "检查查询结果"}
            </button>
            {(checking || checked) && (
              <p className="ai-setup-progress" role="status">
                {checking
                  ? "正在检查最新查询状态…"
                  : inactive
                    ? `检查完成：${inactiveMessage}`
                    : connected
                      ? "检查完成：已检测到成功查询。"
                      : `检查完成：尚未检测到成功查询，请让 ${clientName} 列出项目后重试。`}
              </p>
            )}
            <Message error>{checkError}</Message>
            {!connected && !inactive && (
              <details>
                <summary>仍待测试？检查配置与网络</summary>
                <p>
                  请确认 Node 包支持文件引用、已重启
                  {clientName}
                  、服务地址和网络可达，并自行核对文件路径与权限，确保使用本次生成的
                  Key。不要向模型发送文件内容或环境变量值。修正配置后可再次列出项目，现有
                  Key 仍可使用。
                </p>
              </details>
            )}
            {replacement &&
              connected &&
              (replacement.revokedAt === null ? (
                <>
                  <p>
                    新 Key 已验证。请撤销旧 Key，结束两条连接同时有效的过渡期。
                  </p>
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void onRevokeOld?.(replacement.id)}
                  >
                    撤销旧 Key
                  </button>
                </>
              ) : (
                <p>旧 Key 已撤销，新 Key 可继续使用。</p>
              ))}
            {!qoder && (
              <p>
                若已使用 Codex OAuth
                连接日序，建议只启用一条连接，以免工具重复。
              </p>
            )}
            {onRevoke && !inactive && (
              <button
                className="text-button danger"
                disabled={revoking}
                onClick={() => void onRevoke(keyId)}
              >
                {revoking ? "正在撤销…" : "撤销连接"}
              </button>
            )}
          </section>
        </div>
      ) : (
        <>
          <label>
            连接名称
            <input
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <fieldset disabled={busy}>
            <legend>授权能力</legend>
            <p>连接确认需要查询能力；此能力已勾选且不可取消。</p>
            {options.slice(0, 2).map(scopeOption)}
            <details>
              <summary>更多权限</summary>
              {options.slice(2).map(scopeOption)}
            </details>
          </fieldset>
          <p>
            Key
            以你的身份访问，直到撤销。提交、任务和分享能力可能更新已有公开页。
          </p>
          <button
            className="primary"
            disabled={busy || !name.trim() || !scopes.length}
            onClick={() => void create()}
          >
            {busy ? "正在生成…" : "生成授权 Key"}
          </button>
        </>
      )}
    </section>
  );
}
