import { useState } from "react";

export function AiConnectionGuide({
  scopes,
  client = "Codex",
  reconnect = false,
}: {
  scopes: string[];
  client?: "Codex" | "Qoder" | "Antigravity";
  reconnect?: boolean;
}) {
  const name = "daily_flow";
  const endpoint = `${window.location.origin}/mcp`;
  const jsonConfig = client !== "Codex";
  const loginCommand = `codex mcp login ${name} --scopes ${scopes.join(",")}`;
  const initialText = jsonConfig
    ? JSON.stringify(
        {
          mcpServers: {
            [name]:
              client === "Antigravity"
                ? {
                    serverUrl: endpoint,
                    oauth: { clientId: "daily-flow-antigravity" },
                  }
                : {
                    type: "streamable-http",
                    url: endpoint,
                    oauth: { enabled: true, clientId: "qoder", scopes },
                  },
          },
        },
        null,
        2,
      )
    : reconnect
      ? loginCommand
      : [
          `codex mcp add ${name} --url ${JSON.stringify(endpoint)} --oauth-client-id daily-flow-codex`,
          `if ($LASTEXITCODE -eq 0) { ${loginCommand} }`,
        ].join("\n");
  const [text, setText] = useState(initialText);
  const buttonLabel = jsonConfig
    ? "复制连接配置"
    : reconnect
      ? "复制授权命令"
      : "复制连接并授权命令";
  const [copyLabel, setCopyLabel] = useState(buttonLabel);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyLabel("已复制");
    } catch {
      setCopyLabel("复制失败，请手动复制");
    }
  }

  return (
    <section
      className="ai-connection-guide"
      aria-label={reconnect ? `重新授权 ${client}` : `连接 ${client} 指引`}
    >
      <label>
        {jsonConfig
          ? `${client} 连接配置（JSON）`
          : reconnect
            ? "授权命令"
            : "PowerShell 连接并授权命令"}
        <textarea
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setCopyLabel(buttonLabel);
          }}
          rows={jsonConfig ? 7 : reconnect ? 3 : 5}
          spellCheck={false}
        />
      </label>
      <button
        className="primary"
        disabled={!text.trim()}
        onClick={() => void copy()}
      >
        {copyLabel}
      </button>
    </section>
  );
}
