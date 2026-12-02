import { test, expect } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../application.ts";
import { mcpClient } from "../mcp-support.ts";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

type Fixture = {
  origin: string;
  close: () => Promise<void>;
};

test("创建 Key 后列表刷新失败不能误报连接不存在，重试后可确认查询", async ({
  page,
}) => {
  const f = await fixture(page, "key-create-refresh-failure");
  let client: Awaited<ReturnType<typeof mcpClient>> | undefined;
  try {
    const headers = { Origin: f.origin, Connection: "close" };
    const old = await (
      await page.request.post(`${f.origin}/api/ai/keys`, {
        headers,
        data: { name: "保留旧 Key", scopes: ["progress:read"] },
      })
    ).json();
    await page.goto(`${f.origin}/ai`);
    await page
      .getByRole("button", { name: "更换 Key / 调整能力", exact: true })
      .click();
    const panel = page.getByRole("region", {
      name: "更换 Node 授权 Key",
      exact: true,
    });
    await page.route("**/api/ai/connections", (route) => route.abort("failed"));
    const createdResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/ai/keys" &&
        response.request().method() === "POST",
    );
    await panel
      .getByRole("button", { name: "生成授权 Key", exact: true })
      .click();
    const created = await (await createdResponse).json();
    await expect(
      panel.getByRole("button", { name: "检查查询结果", exact: true }),
    ).toBeEnabled();
    await expect(panel.getByText("连接不存在", { exact: true })).toHaveCount(0);
    await expect(
      panel.getByRole("button", { name: "撤销旧 Key", exact: true }),
    ).toHaveCount(0);
    client = await mcpClient(f.origin, created.key);
    expect(
      (await client.callTool({ name: "list_projects", arguments: {} })).isError,
    ).not.toBe(true);
    await page.unroute("**/api/ai/connections");
    await panel
      .getByRole("button", { name: "检查查询结果", exact: true })
      .click();
    await expect(panel.getByText("已连接", { exact: true })).toBeVisible();
    const connections = await (
      await page.request.get(`${f.origin}/api/ai/connections`, { headers })
    ).json();
    expect(
      connections.find((connection: { id: string }) => connection.id === old.id)
        .revokedAt,
    ).toBeNull();
  } finally {
    await client?.close();
    await f.close();
  }
});

for (const deleted of [false, true]) {
  test(`外部${deleted ? "删除" : "撤销"}：新 Key 曾成功查询也不能引导撤销旧 Key`, async ({
    page,
    request,
  }) => {
    const f = await fixture(page, "external-key-revocation");
    let client: Awaited<ReturnType<typeof mcpClient>> | undefined;
    try {
      const headers = { Origin: f.origin, Connection: "close" };
      const oldResponse = await page.request.post(`${f.origin}/api/ai/keys`, {
        headers,
        data: { name: "保留旧连接", scopes: ["progress:read"] },
      });
      expect(oldResponse.status()).toBe(201);
      const old = await oldResponse.json();
      await page.goto(`${f.origin}/ai`);
      await page
        .getByRole("button", { name: "更换 Key / 调整能力", exact: true })
        .click();
      const panel = page.getByRole("region", {
        name: "更换 Node 授权 Key",
        exact: true,
      });
      const createdResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/ai/keys" &&
          response.request().method() === "POST",
      );
      await panel
        .getByRole("button", { name: "生成授权 Key", exact: true })
        .click();
      const created = await (await createdResponse).json();
      client = await mcpClient(f.origin, created.key);
      expect(
        (await client.callTool({ name: "list_projects", arguments: {} }))
          .isError,
      ).not.toBe(true);
      await panel
        .getByRole("button", { name: "检查查询结果", exact: true })
        .click();
      await expect(panel.getByText("已连接", { exact: true })).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "撤销旧 Key", exact: true }),
      ).toBeVisible();
      expect(
        (
          await request.post(`${f.origin}/api/login`, {
            headers,
            data: {
              email: "key-ui@example.test",
              password: "BrowserFixture2026!",
            },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await request.post(
            `${f.origin}/api/ai/connections/${created.id}/revoke`,
            { headers, data: {} },
          )
        ).status(),
      ).toBe(201);
      if (deleted)
        expect(
          (
            await request.post(
              `${f.origin}/api/ai/connections/${created.id}/delete`,
              { headers, data: {} },
            )
          ).status(),
        ).toBe(200);
      await panel
        .getByRole("button", { name: "检查查询结果", exact: true })
        .click();
      await expect(
        panel.getByText(deleted ? "连接不存在" : "已撤销", { exact: true }),
      ).toBeVisible();
      await expect(panel.getByText("已连接", { exact: true })).toHaveCount(0);
      await expect(
        panel.getByRole("button", { name: "撤销旧 Key", exact: true }),
      ).toHaveCount(0);
      const connections = await (
        await request.get(`${f.origin}/api/ai/connections`, { headers })
      ).json();
      expect(
        connections.find(
          (connection: { id: string }) => connection.id === old.id,
        ).revokedAt,
      ).toBeNull();
    } finally {
      await client?.close();
      await f.close();
    }
  });
}

async function fixture(page: import("@playwright/test").Page, label: string) {
  const directory = await mkdtemp(join(tmpdir(), `daily-${label}-`));
  const app = await createApp({
    databasePath: join(directory, "test.sqlite"),
    staticDirectory: join(process.cwd(), "dist"),
  });
  const server = await app.listen(0);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const origin = `http://127.0.0.1:${address.port}`;
  expect(
    (
      await page.request.post(`${origin}/api/setup`, {
        headers: { Origin: origin },
        data: {
          name: "Key 成员",
          email: "key-ui@example.test",
          password: "BrowserFixture2026!",
          teamName: "隔离团队",
        },
      })
    ).status(),
  ).toBe(201);
  return {
    origin,
    directory,
    close: async () => {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("同址独立配置可键盘返回，创建前后区域分组清楚且正文默认隐藏", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const f = await fixture(page, "focused-key-ui");
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${f.origin}/ai`);
    const add = page.getByRole("button", {
      name: "通过 Node 连接",
      exact: true,
    });
    await add.focus();
    await add.press("Enter");
    await expect(page).toHaveURL(`${f.origin}/ai`);
    await expect(page.getByRole("region", { name: "已有连接" })).toHaveCount(0);
    const focused = page.getByRole("region", { name: "连接配置", exact: true });
    const back = focused.getByRole("button", {
      name: "返回连接管理",
      exact: true,
    });
    await expect(back).toBeFocused();
    // 创建前只处理名称与能力，客户端配置步骤不提前出现。
    await expect(focused.getByLabel("服务地址", { exact: true })).toHaveCount(
      0,
    );
    await focused.getByLabel("连接名称", { exact: true }).fill("专注配置助手");
    await focused
      .getByRole("button", { name: "生成授权 Key", exact: true })
      .click();
    const panel = focused.getByRole("region", {
      name: "Node 授权 Key",
      exact: true,
    });
    await expect(
      panel.getByRole("heading", { name: "保存密钥", exact: true }),
    ).toBeFocused();
    for (const name of ["保存密钥", "客户端配置", "连接检查"])
      await expect(
        panel.getByRole("region", { name, exact: true }),
      ).toBeVisible();
    await expect(
      panel.getByRole("heading", { name: "专注配置助手", exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByText("查询团队工作进展 · 读写本人日报草稿", { exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByRole("textbox", { name: "授权 Key", exact: true }),
    ).toHaveCount(0);
    await expect(panel.getByText(/无法再次取回/)).toBeVisible();
    await panel.getByText("密钥保管说明").click();
    await expect(panel.getByText(/服务端只保存凭证摘要/)).toBeVisible();
    await panel
      .getByLabel("本地包路径")
      .fill("C:/tools/daily-flow-mcp-0.1.0.tgz");
    await panel
      .getByLabel("密钥文件路径", { exact: true })
      .fill("C:/Users/member/.daily-flow/member.key");
    await expect(
      panel.getByRole("button", { name: "复制 Codex 配置", exact: true }),
    ).toBeEnabled();
    await expect(
      panel.getByRole("button", { name: "检查查询结果", exact: true }),
    ).toBeEnabled();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: testInfo.outputPath("focused-key-golden-1440.png"),
      fullPage: true,
    });
    await back.focus();
    await back.press("Enter");
    await expect(add).toBeFocused();
    await expect(page.getByRole("region", { name: "已有连接" })).toBeVisible();
    for (const width of [720, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page
        .getByRole("button", { name: "通过 Node 连接", exact: true })
        .click();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${width} 横向溢出`,
      ).toBe(true);
      await expect(
        focused.getByRole("button", { name: "生成授权 Key", exact: true }),
      ).toBeEnabled();
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: testInfo.outputPath(`focused-key-${width}.png`),
        fullPage: true,
      });
      await focused.getByRole("button", { name: "返回连接管理" }).click();
    }
    expect(errors).toEqual([]);
  } finally {
    await f.close();
  }
});

test("检查查询有加载、失败与重试反馈，失败不撤销已创建的 Key", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  const f = await fixture(page, "focused-errors");
  try {
    await page.goto(`${f.origin}/ai`);
    await page
      .getByRole("button", { name: "通过 Node 连接", exact: true })
      .click();
    const focused = page.getByRole("region", { name: "连接配置", exact: true });
    const panel = focused.getByRole("region", {
      name: "Node 授权 Key",
      exact: true,
    });
    await panel.getByLabel("连接名称", { exact: true }).fill("检查反馈助手");
    await panel.getByRole("button", { name: "生成授权 Key" }).click();
    const configuration = panel.getByRole("region", {
      name: "客户端配置",
      exact: true,
    });
    const check = panel.getByRole("region", {
      name: "连接检查",
      exact: true,
    });
    await configuration
      .getByLabel("本地包路径")
      .fill("C:/tools/daily-flow-mcp-0.1.0.tgz");
    await configuration
      .getByLabel("密钥文件路径", { exact: true })
      .fill("C:/Users/member/.daily-flow/member.key");
    // Reject only the browser clipboard boundary, not application collaborators.
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => {
        throw new DOMException("denied", "NotAllowedError");
      };
    });
    await configuration
      .getByRole("button", { name: "复制 Codex 配置", exact: true })
      .click();
    await expect(configuration.getByRole("alert")).toContainText(
      "请选中Codex 配置手动复制",
    );
    const text = configuration.getByRole("textbox", {
      name: "Codex 配置",
      exact: true,
    });
    await text.focus();
    await text.press("ControlOrMeta+A");
    expect(
      await text.evaluate((element: HTMLTextAreaElement) =>
        element.value.slice(element.selectionStart, element.selectionEnd),
      ),
    ).toContain("DAILY_FLOW_API_KEY_FILE");
    await page.setViewportSize({ width: 720, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: testInfo.outputPath("focused-clipboard-error-720.png"),
      fullPage: true,
    });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/ai/connections", async (route) => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    });
    const checkButton = check.getByRole("button", {
      name: "检查查询结果",
      exact: true,
    });
    await checkButton.click();
    try {
      await expect(
        check.getByRole("button", { name: "正在检查…", exact: true }),
      ).toBeDisabled();
      await expect(check.getByRole("status")).toContainText("正在检查");
    } finally {
      release();
    }
    await expect(checkButton).toBeEnabled();
    await expect(check.getByRole("status")).toContainText("尚未检测到成功查询");
    await page.unroute("**/api/ai/connections");
    await page.route("**/api/ai/connections", (route) => route.abort("failed"));
    await checkButton.click();
    await expect(check.getByRole("alert")).toContainText("检查失败");
    await expect(check.getByRole("alert")).toContainText("重试");
    await expect(checkButton).toBeEnabled();
    await expect(check.getByText(/已连接：/)).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: testInfo.outputPath("focused-check-error-720.png"),
      fullPage: true,
    });
    await page.unroute("**/api/ai/connections");
    await checkButton.click();
    await expect(check.getByRole("alert")).toHaveCount(0);
    await expect(check.getByRole("status")).toContainText("尚未检测到成功查询");
    // A failed check keeps the connection usable and unrevoked.
    const listed = await (
      await page.request.get(`${f.origin}/api/ai/connections`, {
        headers: { Origin: f.origin },
      })
    ).json();
    expect(listed).toHaveLength(1);
    expect(listed[0].revokedAt).toBeNull();
    expect(errors).toEqual([]);
    expect(consoleErrors).toEqual([expect.stringMatching(/net::ERR_FAILED/)]);
  } finally {
    await f.close();
  }
});

test("Qoder 默认显示可复制的 OAuth 配置，授权与重新连接均显示 Qoder", async ({
  page,
}) => {
  const f = await fixture(page, "qoder-oauth-guide");
  try {
    await page.goto(`${f.origin}/ai`);
    const opener = page.getByRole("button", {
      name: "连接 Qoder",
      exact: true,
    });
    await opener.click();
    const guide = page.getByRole("region", { name: "连接 Qoder 指引" });
    await expect(guide.locator("textarea")).toHaveCount(1);
    await expect(guide.getByRole("button")).toHaveCount(1);
    await page.screenshot({
      path: test.info().outputPath("qoder-oauth-guide.png"),
    });
    await expect(
      page.getByRole("button", { name: "生成授权 Key" }),
    ).toHaveCount(0);
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: f.origin,
      });
    await guide.getByRole("button", { name: "复制连接配置" }).click();
    await expect(guide.getByRole("button", { name: "已复制" })).toBeVisible();
    const server = JSON.parse(
      await page.evaluate(() => navigator.clipboard.readText()),
    ).mcpServers.daily_flow;
    expect(server).toEqual({
      type: "streamable-http",
      url: f.origin + "/mcp",
      oauth: {
        enabled: true,
        clientId: "qoder",
        scopes: ["progress:read", "drafts:write"],
      },
    });
    await page.getByRole("button", { name: "返回连接管理" }).click();
    await expect(opener).toBeFocused();

    const request = {
      client_id: server.oauth.clientId,
      resource: server.url,
      redirect_uri: "http://127.0.0.1:57231/oauth/callback",
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: "A".repeat(43),
      state: "qoder-ui",
      scope: server.oauth.scopes.join(" "),
    };
    await page.goto(
      `${f.origin}/oauth/authorize?${new URLSearchParams(request)}`,
    );
    await expect(
      page.getByRole("heading", { name: "授权 Qoder" }),
    ).toBeVisible();
    await expect(page.getByLabel("查询团队工作进展")).toBeChecked();
    const approval = await page.request.post(`${f.origin}/api/ai/authorize`, {
      headers: { Origin: f.origin },
      data: { request, approve: true, scopes: ["progress:read"] },
    });
    expect(approval.status()).toBe(201);
    await page.goto(`${f.origin}/ai`);
    const row = page.getByRole("article").filter({
      has: page.getByRole("heading", { name: "Qoder", exact: true }),
    });
    await expect(row.getByText("OAuth", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "撤销连接" }).click();
    await row.getByRole("button", { name: "重新授权" }).click();
    const reconnect = page.getByRole("region", { name: "重新授权 Qoder" });
    const config = JSON.parse(
      await reconnect.getByRole("textbox").inputValue(),
    );
    expect(config.mcpServers.daily_flow.oauth.scopes).toEqual([
      "progress:read",
    ]);
  } finally {
    await f.close();
  }
});

test("Antigravity 复制配置后可分项授权、读取项目、刷新和撤销", async ({
  page,
}) => {
  const f = await fixture(page, "antigravity-oauth");
  try {
    await page.goto(`${f.origin}/ai`);
    await page.getByRole("button", { name: "连接 Antigravity" }).click();
    const guide = page.getByRole("region", { name: "连接 Antigravity 指引" });
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: f.origin,
      });
    await guide.getByRole("button", { name: "复制连接配置" }).click();
    await expect(guide.getByRole("button", { name: "已复制" })).toBeVisible();
    const config = JSON.parse(
      await page.evaluate(() => navigator.clipboard.readText()),
    );
    const server = config.mcpServers.daily_flow;
    expect(server).toEqual({
      serverUrl: f.origin + "/mcp",
      oauth: { clientId: "daily-flow-antigravity" },
    });

    const callback = "https://antigravity.google/oauth-callback";
    const verifier = randomBytes(32).toString("base64url");
    const request = new URLSearchParams({
      client_id: server.oauth.clientId,
      resource: server.serverUrl,
      redirect_uri: callback,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      state: "antigravity-ui",
      scope: "progress:read drafts:write",
    });
    // Handle the registered callback inside Playwright so the test stays local.
    await page.route("https://antigravity.google/**", (route) =>
      route.fulfill({ body: "OK" }),
    );
    await page.goto(`${f.origin}/oauth/authorize?${request}`);
    await expect(
      page.getByRole("heading", { name: "授权 Antigravity" }),
    ).toBeVisible();
    await page.getByLabel("读写本人日报草稿").uncheck();
    await page.getByRole("button", { name: "允许所选能力" }).click();
    await page.waitForURL(callback + "?**");
    const returned = new URL(page.url()).searchParams;
    expect(returned.get("state")).toBe(request.get("state"));
    expect(returned.get("iss")).toBe(f.origin);
    const code = returned.get("code");
    if (!code) throw new Error("未收到授权码");
    const exchange = (fields: Record<string, string>) =>
      page.request.post(`${f.origin}/oauth/token`, {
        form: {
          client_id: server.oauth.clientId,
          resource: server.serverUrl,
          ...fields,
        },
      });
    const issued = await exchange({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: callback,
    });
    expect(issued.status()).toBe(200);
    const token = await issued.json();
    expect(token.scope).toBe("progress:read");
    const refresh = (refresh_token: string) =>
      exchange({ grant_type: "refresh_token", refresh_token });
    const renewed = await refresh(token.refresh_token);
    expect(renewed.status()).toBe(200);
    const rotated = await renewed.json();
    const client = await mcpClient(f.origin, rotated.access_token);
    try {
      const projects = await client.callTool({
        name: "list_projects",
        arguments: {},
      });
      expect(projects.isError).toBeUndefined();
      expect(projects.structuredContent).toBeDefined();
    } finally {
      await client.close();
    }
    await page.goto(`${f.origin}/ai`);
    const row = page
      .getByRole("article")
      .filter({
        has: page.getByRole("heading", { name: "Antigravity", exact: true }),
      });
    await expect(row.getByText("已授权", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "撤销连接" }).click();
    await row.getByRole("button", { name: "重新授权" }).click();
    const reconnect = page.getByRole("region", {
      name: "重新授权 Antigravity",
    });
    expect(
      JSON.parse(await reconnect.getByRole("textbox").inputValue()),
    ).toEqual(config);
    expect((await refresh(rotated.refresh_token)).status()).toBe(400);
  } finally {
    await f.close();
  }
});

test("Qoder 分项授权可用生成的 JSON 查询项目，更换与撤销按连接生效", async ({
  page,
}) => {
  const f = await fixture(page, "qoder-key");
  const client = new Client({ name: "qoder-config-fixture", version: "1" });
  try {
    await page.goto(`${f.origin}/ai`);
    await page.getByRole("button", { name: "连接 Qoder", exact: true }).click();
    await page.getByRole("button", { name: "改用授权 Key" }).click();
    const panel = page.getByRole("region", {
      name: "Qoder 授权 Key",
      exact: true,
    });
    await panel.getByLabel("读写本人日报草稿").uncheck();
    const response = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/ai/keys" &&
        r.request().method() === "POST",
    );
    await panel.getByRole("button", { name: "生成授权 Key" }).click();
    const { key } = await (await response).json();
    const keyPath = join(f.directory, "测试 key.txt");
    await writeFile(keyPath, key, { mode: 0o600 });
    await panel.getByLabel("密钥文件路径", { exact: true }).fill(keyPath);
    const copyButton = panel.getByRole("button", { name: "复制 Qoder 配置" });
    await expect(copyButton).toBeDisabled();
    await panel
      .getByLabel("Node 入口文件路径")
      .fill(join(process.cwd(), "packages/mcp-node/bin/daily-flow-mcp.mjs"));
    await expect(copyButton).toBeEnabled();
    const json = await panel
      .getByLabel("Qoder 配置", { exact: true })
      .inputValue();
    expect(json).not.toContain(key);
    const server = JSON.parse(json).mcpServers.daily_flow;
    expect(server.env).toEqual({
      DAILY_FLOW_URL: `${f.origin}/mcp`,
      DAILY_FLOW_API_KEY_FILE: keyPath.replaceAll("\\", "/"),
    });
    await client.connect(
      new StdioClientTransport({ ...server, stderr: "pipe" }),
    );
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(tools).toContain("list_projects");
    expect(tools).not.toContain("create_draft");
    expect(
      (await client.callTool({ name: "list_projects", arguments: {} })).isError,
    ).not.toBe(true);
    await panel.getByRole("button", { name: "检查查询结果" }).click();
    await expect(panel.getByText("已连接", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "返回连接管理" }).click();
    await page.reload();
    const row = page
      .getByRole("article")
      .filter({ hasText: "Qoder · 授权 Key" });
    await row.getByRole("button", { name: "更换 Key / 调整能力" }).click();
    const replace = page.getByRole("region", { name: "更换 Qoder 授权 Key" });
    await expect(replace.getByLabel("读写本人日报草稿")).not.toBeChecked();
    await replace.getByLabel("读写本人日报草稿").check();
    await replace.getByRole("button", { name: "生成授权 Key" }).click();
    await expect(
      replace.getByLabel("Qoder 配置", { exact: true }),
    ).toBeVisible();
    await replace.getByRole("button", { name: "返回连接管理" }).click();
    const original = row.filter({
      has: page.getByRole("heading", { name: "我的 Qoder", exact: true }),
    });
    const updated = row.filter({
      has: page.getByRole("heading", { name: "我的 Qoder（新）", exact: true }),
    });
    await expect(updated.getByText(/读写本人日报草稿/)).toBeVisible();
    await original.getByRole("button", { name: "撤销连接" }).click();
    await expect(original.getByText("已撤销", { exact: true })).toBeVisible();
    await expect(updated.getByText("待测试", { exact: true })).toBeVisible();
    await expect(client.listTools()).rejects.toThrow();
  } finally {
    await client.close();
    await f.close();
  }
});

test("网页创建 Key 只显示一次、配置仅引用文件并可撤销", async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  const f = await fixture(page, "key-ui");
  let client: Client | undefined;
  let replacementClient: Awaited<ReturnType<typeof mcpClient>> | undefined;
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${f.origin}/ai`);
    await page
      .getByRole("button", { name: "通过 Node 连接", exact: true })
      .click();
    const focused = page.getByRole("region", { name: "连接配置", exact: true });
    const panel = focused.getByRole("region", {
      name: "Node 授权 Key",
      exact: true,
    });
    await expect(panel.getByLabel("查询团队工作进展")).toBeChecked();
    await expect(panel.getByLabel("查询团队工作进展")).toBeDisabled();
    await expect(panel.getByLabel("读写本人日报草稿")).toBeChecked();
    await expect(panel.getByText("提交本人日报")).not.toBeVisible();
    await panel.getByText("更多权限").click();
    for (const consequence of [
      "正式提交本人日报，并更新关联项目的公开进展。",
      "创建任务或更新状态，可能改变公开任务列表。",
      "创建或关闭本人公开链接，让持链接者查看所选范围。",
    ])
      await expect(panel.getByText(consequence, { exact: true })).toBeVisible();
    await expect(panel.getByLabel("提交本人日报")).not.toBeChecked();
    await expect(panel.getByLabel("创建任务和更新任务状态")).not.toBeChecked();
    await expect(panel.getByLabel("创建和关闭本人公开链接")).not.toBeChecked();
    await panel.getByLabel("连接名称", { exact: true }).fill("我的桌面助手");
    await panel
      .getByRole("button", { name: "生成授权 Key", exact: true })
      .click();
    await expect(
      panel.getByRole("button", { name: "显示 Key", exact: true }),
    ).toBeVisible();
    await expect(
      panel.getByRole("textbox", { name: "授权 Key", exact: true }),
    ).toHaveCount(0);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => {
        throw new DOMException("Clipboard access denied", "NotAllowedError");
      };
    });
    await panel.getByRole("button", { name: "复制 Key", exact: true }).click();
    // 自动复制失败时展开正文，成员仍能取到这次唯一的 Key。
    await expect(panel.getByRole("alert")).toHaveText(
      "无法自动复制，已展开 Key 正文，请手动选中复制。",
    );
    await expect(
      panel.getByRole("textbox", { name: "授权 Key", exact: true }),
    ).toHaveValue(/^dfk_/);
    const key = await panel
      .getByRole("textbox", { name: "授权 Key", exact: true })
      .inputValue();
    await panel
      .getByRole("button", { name: "隐藏 Key 正文", exact: true })
      .click();
    await expect(
      panel.getByRole("textbox", { name: "授权 Key", exact: true }),
    ).toHaveCount(0);
    expect(await page.content()).not.toContain(key);
    // 隐藏只改变展示：再次显示仍是同一正文，尚未销毁。
    await panel.getByRole("button", { name: "显示 Key", exact: true }).click();
    await expect(
      panel.getByRole("textbox", { name: "授权 Key", exact: true }),
    ).toHaveValue(key);
    await panel
      .getByRole("button", { name: "隐藏 Key 正文", exact: true })
      .click();
    await expect(panel.getByLabel("服务地址", { exact: true })).toHaveValue(
      `${f.origin}/mcp`,
    );
    const memberFile = join(f.directory, "temporary-member.key");
    await writeFile(memberFile, `${key}\n`, { mode: 0o600 });
    client = new Client({ name: "browser-key-node-query", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(process.cwd(), "packages/mcp-node/bin/daily-flow-mcp.mjs")],
      env: { DAILY_FLOW_URL: f.origin, DAILY_FLOW_API_KEY_FILE: memberFile },
      stderr: "pipe",
    });
    let nodeErrors = "";
    transport.stderr?.on("data", (chunk) => {
      nodeErrors += String(chunk);
    });
    await client.connect(transport);
    expect(nodeErrors).not.toContain(key);
    const packagePath = panel.getByLabel("本地包路径");
    await expect(
      panel.getByRole("button", { name: "复制 Codex 配置" }),
    ).toBeDisabled();
    await packagePath.fill("C:/tools/daily-flow-mcp-0.1.0.tgz");
    await expect(panel.getByText(/不包含密钥正文/)).toBeVisible();
    const filePath = panel.getByLabel("密钥文件路径", { exact: true });
    const copyConfiguration = panel.getByRole("button", {
      name: "复制 Codex 配置",
    });
    await expect(copyConfiguration).toBeDisabled();
    await expect(panel.getByLabel("Codex 配置", { exact: true })).toHaveValue(
      "请先填写密钥文件的绝对路径。",
    );
    for (const invalidPath of [
      "./member.key",
      "~/member.key",
      "%USERPROFILE%/member.key",
      key,
    ]) {
      await filePath.fill(invalidPath);
      await expect(filePath).toHaveAttribute("aria-invalid", "true");
      await expect(copyConfiguration).toBeDisabled();
      expect(
        await panel.getByLabel("Codex 配置", { exact: true }).inputValue(),
      ).not.toContain(key);
    }
    await filePath.fill("C:\\Users\\本地 成员\\.daily-flow\\member.key");
    await expect(filePath).toHaveAttribute("aria-invalid", "false");
    await expect(copyConfiguration).toBeEnabled();
    const configuration = await panel
      .getByLabel("Codex 配置", { exact: true })
      .inputValue();
    expect(configuration).toContain("[mcp_servers.daily_flow_node]");
    expect(configuration).toContain('command = "cmd"');
    expect(configuration).toContain(
      'args = ["/c","npx","--yes","--package=C:/tools/daily-flow-mcp-0.1.0.tgz","daily-flow-mcp"]',
    );
    expect(configuration).toContain(`DAILY_FLOW_URL = "${f.origin}/mcp"`);
    expect(configuration).toContain(
      'DAILY_FLOW_API_KEY_FILE = "C:/Users/本地 成员/.daily-flow/member.key"',
    );
    expect(configuration).not.toContain("DAILY_FLOW_API_KEY =");
    expect(configuration).not.toContain(key);
    expect(await page.content()).not.toContain(key);
    await expect(panel.getByText(/待测试：完成列出项目后/)).toBeVisible();
    await panel.getByRole("button", { name: "检查查询结果" }).click();
    await expect(panel.getByText(/待测试：完成列出项目后/)).toBeVisible();
    await focused.getByRole("button", { name: "返回连接管理" }).click();
    await expect(
      page.getByText("请让 Codex 列出项目，再刷新连接。", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("待测试", { exact: true })).toBeVisible();
    const emptyRead = await client.callTool({
      name: "list_projects",
      arguments: { query: "no-such-project-ui-2026" },
    });
    expect(emptyRead.isError).not.toBe(true);
    expect(emptyRead.structuredContent).toMatchObject({ items: [] });
    expect(nodeErrors).not.toContain(key);
    // 回到列表后正文已不在页面上；连接检查以真实查询成功为准。
    expect(await page.locator("body").innerText()).not.toContain(key);
    const listed = await (
      await page.request.get(`${f.origin}/api/ai/connections`, {
        headers: { Origin: f.origin },
      })
    ).json();
    expect(listed[0].lastReadSucceededAt).not.toBeNull();
    await page
      .getByRole("button", { name: "更换 Key / 调整能力", exact: true })
      .click();
    const replacement = focused.getByRole("region", {
      name: "更换 Node 授权 Key",
      exact: true,
    });
    await expect(replacement.getByText(/旧连接：我的桌面助手/)).toBeVisible();
    await expect(replacement.getByLabel("查询团队工作进展")).toBeChecked();
    await expect(replacement.getByLabel("读写本人日报草稿")).toBeChecked();
    await replacement.getByLabel("读写本人日报草稿").uncheck();
    await replacement.getByText("更多权限").click();
    await replacement.getByLabel("创建任务和更新任务状态").check();
    await replacement.getByRole("button", { name: "生成授权 Key" }).click();
    await expect(
      replacement.getByRole("textbox", { name: "授权 Key", exact: true }),
    ).toHaveCount(0);
    await replacement
      .getByRole("button", { name: "显示 Key", exact: true })
      .click();
    const replacementKey = await replacement
      .getByRole("textbox", { name: "授权 Key", exact: true })
      .inputValue();
    await expect(
      replacement.getByText(/替换原 daily_flow_node 配置/),
    ).toBeVisible();
    expect(replacementKey).toMatch(/^dfk_/);
    expect(replacementKey).not.toBe(key);
    await replacement
      .getByRole("button", { name: "隐藏 Key 正文", exact: true })
      .click();
    expect(await page.content()).not.toContain(replacementKey);
    // 新 Key 尚未成功查询前，旧 Key 仍按原能力可用，也不出现撤销入口。
    expect(
      replacement.getByRole("button", { name: "撤销旧 Key", exact: true }),
    ).toHaveCount(0);
    const oldTools = (await client.listTools()).tools.map((tool) => tool.name);
    expect(oldTools).toContain("create_draft");
    expect(oldTools).not.toContain("create_task");
    expect(
      (await client.callTool({ name: "list_projects", arguments: {} })).isError,
    ).not.toBe(true);
    replacementClient = await mcpClient(f.origin, replacementKey);
    const replacementTools = (await replacementClient.listTools()).tools.map(
      (tool) => tool.name,
    );
    expect(replacementTools).toContain("create_task");
    expect(replacementTools).not.toContain("create_draft");
    const failedReplacementRead = await replacementClient.callTool({
      name: "get_project",
      arguments: { id: "b363797c-6e15-4ef4-adbc-13d37009d356" },
    });
    expect(failedReplacementRead.isError).toBe(true);
    await replacement.getByRole("button", { name: "检查查询结果" }).click();
    await expect(replacement.getByText(/待测试：完成列出项目后/)).toBeVisible();
    await expect(
      replacement.getByRole("button", { name: "撤销旧 Key", exact: true }),
    ).toHaveCount(0);
    expect(
      (
        await replacementClient.callTool({
          name: "list_projects",
          arguments: {},
        })
      ).isError,
    ).not.toBe(true);
    await replacement.getByRole("button", { name: "检查查询结果" }).click();
    await expect(replacement.getByText(/已连接：这个 Key/)).toBeVisible();
    await expect(
      replacement.getByRole("button", { name: "撤销旧 Key", exact: true }),
    ).toBeVisible();
    await replacement.getByRole("button", { name: "撤销旧 Key" }).click();
    await expect(
      replacement.getByText("旧 Key 已撤销，新 Key 可继续使用。", {
        exact: true,
      }),
    ).toBeVisible();
    await focused.getByRole("button", { name: "返回连接管理" }).click();
    await expect(page.getByText("已撤销", { exact: true })).toBeVisible();
    const oldConnection = page.getByRole("article").filter({
      has: page.getByRole("heading", {
        name: "我的桌面助手",
        exact: true,
      }),
    });
    await expect(
      oldConnection.getByText("需要再次连接时，请生成新的授权 Key。"),
    ).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await oldConnection.getByRole("button", { name: "删除记录" }).click();
    await expect(oldConnection).toHaveCount(0);
    const rejected = await page.request.get(`${f.origin}/mcp`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(rejected.status()).toBe(401);
    expect(
      (
        await replacementClient.callTool({
          name: "list_projects",
          arguments: {},
        })
      ).isError,
    ).not.toBe(true);
  } finally {
    await client?.close();
    await replacementClient?.close();
    await f.close();
    expect(consoleErrors).toEqual([]);
  }
});
