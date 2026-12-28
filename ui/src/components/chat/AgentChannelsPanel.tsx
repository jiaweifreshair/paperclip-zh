import { useQuery } from "@tanstack/react-query";
import { ExternalLink, MessageSquarePlus } from "lucide-react";
import { chatEndpointsApi, type ChatEndpoint, type ChatEndpointStatus, type ChatProvider } from "@/api/chatEndpoints";
import { useQueryView } from "@/components/QueryView";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { useChatConnectorsEnabled, chatProviderVisible } from "@/hooks/useChatConnectorsEnabled";
import { cn } from "@/lib/utils";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { currentLanguage, uiText } from "@/i18n/workbench";

const providerNames: Record<ChatProvider, string> = {
  speko: "Speko",
  slack: "Slack",
  github: "GitHub Code Review Bot",
  discord: "Discord",
  "microsoft-teams": "Microsoft Teams",
  telegram: "Telegram",
  "imessage-photon": "iMessage Photon",
  agentmail: "AgentMail",
};

const statuses: Record<ChatEndpointStatus, string> = {
  draft: "草稿", verifying: "验证中", active: "已启用", paused: "已暂停",
  attention: "需要处理", revoked: "已撤销", archived: "已归档",
};

function providerName(provider: ChatProvider, zh: boolean) {
  return provider === "github" && zh ? "GitHub 代码审查机器人" : providerNames[provider];
}

function ChannelRequirements({ enabled, zh }: { enabled: boolean; zh: boolean }) {
  const requirements: Record<ChatProvider, string> = {
    agentmail: zh ? "授权邮箱和接口密钥，选择长连接或签名回调。" : "Authorize an inbox with an API key and choose a live connection or signed webhooks.",
    github: zh ? "安装应用，选择授权仓库并验证事件回调。" : "Install the app, select repositories and verify webhook delivery.",
    slack: zh ? "安装工作区应用，配置机器人权限和事件签名。" : "Install the workspace app and configure bot permissions and event signing.",
    discord: zh ? "配置应用标识、服务器标识和机器人令牌，授权目标频道。" : "Set the app ID, server ID and bot token, then authorize channels.",
    "microsoft-teams": zh ? "注册组织租户应用，安装机器人并配置消息地址。" : "Register a tenant app, install the bot and set its messaging endpoint.",
    telegram: zh ? "配置机器人令牌和消息回调，再绑定使用者。" : "Set the bot token and webhook, then link users.",
    "imessage-photon": zh ? "配置项目标识和密钥，选择共享私信线路或专属号码。" : "Set the project ID and secret, then select a shared direct line or a dedicated number.",
    speko: zh ? "配置语音角色、接口密钥和可公开访问的安全回调地址。" : "Configure a voice persona, API key and public HTTPS callback.",
  };
  return (
    <details className="rounded-lg border border-border p-4 text-sm">
      <summary className="cursor-pointer font-medium">{zh ? "查看各渠道接入条件" : "View channel requirements"}</summary>
      <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-[auto_1fr]">
        {(Object.keys(requirements) as ChatProvider[]).map((provider) => (
          <div key={provider} className="contents">
            <dt className="font-medium">{providerName(provider, zh)}</dt>
            <dd className="text-muted-foreground">
              {!chatProviderVisible(provider, enabled) && (zh ? "需开启实验性渠道。" : "Requires experimental channels. ")}
              {requirements[provider]}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

// The organization gateway allows reads but does not authorize channel mutations.
// Keep the preview restricted to policy fields, never credentials or setup URLs.
function ChannelSettings({ endpoint, zh }: { endpoint: ChatEndpoint; zh: boolean }) {
  const chat = !["agentmail", "github", "speko"].includes(endpoint.provider);
  const policies = [
    [zh ? "允许私信" : "Allow direct messages", chat ? endpoint.allowDirectMessages : undefined],
    [zh ? "允许群聊" : "Allow group chats", endpoint.provider === "microsoft-teams" ? endpoint.allowGroupChats : undefined],
    [zh ? "频道发起时需提及机器人" : "Require mentions to start a channel thread", endpoint.provider === "slack" ? endpoint.requireAtMention : undefined],
    [zh ? "允许未绑定用户" : "Allow unlinked people", chat ? endpoint.allowUnlinkedPeople : undefined],
  ] as const;
  return (
    <details className="w-full text-sm">
      <summary className="cursor-pointer font-medium">{zh ? "查看当前设置" : "View current settings"}</summary>
      <dl className="mt-2 space-y-1 text-muted-foreground">
        <div className="flex gap-3">
          <dt>{zh ? "负责神经元" : "Assigned agent"}</dt>
          <dd className={cn("truncate", ANALYTICS_MASK_CLASS)}>{endpoint.assignedAgentName}</dd>
        </div>
        {endpoint.publicationMode && (
          <div className="flex gap-3">
            <dt>{zh ? "发布方式" : "Publication"}</dt>
            <dd>{endpoint.publicationMode === "automatic" ? (zh ? "自动发布" : "Automatic") : (zh ? "明确指示后发布" : "Explicit")}</dd>
          </div>
        )}
        {policies.map(([label, value]) => typeof value === "boolean" && (
          <div className="flex gap-3" key={label}>
            <dt>{label}</dt>
            <dd>{value ? (zh ? "是" : "Yes") : (zh ? "否" : "No")}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function AgentChannelsPanel({
  companyId,
  agentId,
}: {
  companyId: string;
  agentId: string;
}) {
  const managed = import.meta.env.MODE === "organization";
  const zh = currentLanguage() === "zh-CN";
  const { enabled, loaded } = useChatConnectorsEnabled();
  const query = useQuery({
    queryKey: queryKeys.chatEndpoints.list(companyId),
    queryFn: () => chatEndpointsApi.list(companyId),
    enabled: Boolean(companyId),
  });
  const view = useQueryView(query);
  const denied = view.errorKind === "forbidden" || view.errorKind === "auth";
  const endpoints = (view.data ?? []).filter(
    (endpoint) =>
      endpoint.companyId === companyId &&
      endpoint.assignedAgentId === agentId && endpoint.status !== "archived" && chatProviderVisible(endpoint.provider, enabled),
  );
  return (
    <section className="max-w-3xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{uiText("Channels")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {managed
              ? (zh ? "组织版仅支持查看。新增、验证、暂停或解除绑定需由有权限的管理员在原生管理端操作。"
                : "Read-only in this organization. An authorized administrator can connect, verify, pause or remove channels in the native console.")
              : uiText("Chat and email identities connected to this agent.")}
          </p>
        </div>
        <Button asChild size="sm">
          <Link to={managed ? "/apps" : `/apps?chatAgentId=${encodeURIComponent(agentId)}`}>
            {managed ? <ExternalLink /> : <MessageSquarePlus />}
            {managed ? (zh ? "浏览连接管理" : "Browse connectors") : uiText("Connect a channel")}
          </Link>
        </Button>
      </div>
      {managed && loaded && <ChannelRequirements enabled={enabled} zh={zh} />}
      {view.kind === "stale" && (
        <p className="text-sm text-muted-foreground">{zh ? "更新暂停，当前显示上次读取的渠道。" : "Updates paused. Showing cached channels."}</p>
      )}
      {view.kind === "error" ? (
        <div role="alert" className="flex items-center gap-3 text-sm">
          {denied
            ? (zh ? "无法读取渠道，请确认登录状态和连接查看权限。" : "Check your sign-in and permission to view channels.")
            : (zh ? "暂时无法读取渠道。" : "Unable to load channels.")}
          {!denied && <Button size="sm" variant="outline" onClick={view.retry} disabled={view.isFetching}>{zh ? "重试" : "Retry"}</Button>}
        </div>
      ) : view.kind === "loading" || view.kind === "reconnecting" || !loaded ? (
        <p className="text-sm text-muted-foreground">{zh ? "正在读取渠道…" : "Loading channels…"}</p>
      ) : endpoints.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-5">
          <p className="text-sm font-medium">{managed
            ? (zh ? "此神经元暂无可见的渠道。" : "No visible channels for this agent.")
            : uiText("No channels connected")}</p>
          {!managed && (
            <>
              <p className="mt-1 text-sm text-muted-foreground">{uiText("Connect an agent identity from Connectors.")}</p>
              <Button asChild className="mt-3" variant="outline" size="sm">
                <Link to="/apps">{uiText("Open Connectors")}</Link>
              </Button>
            </>
          )}
        </div>
      ) : (
        <div className="divide-y divide-border border-y border-border">
          {endpoints.map((endpoint) => (
            <div
              key={endpoint.id}
              className="flex flex-wrap items-center gap-3 py-4"
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">
                  {providerName(endpoint.provider, zh)}
                </p>
                <p className={cn("truncate text-xs text-muted-foreground", ANALYTICS_MASK_CLASS)}>
                  {endpoint.botLabel ??
                    endpoint.providerAccountLabel ??
                    (zh ? "渠道身份" : "Provider identity")}
                </p>
              </div>
              <Badge variant="outline">{zh ? statuses[endpoint.status] : endpoint.status.replace(/[_-]/g, " ")}</Badge>
              <Button asChild size="sm" variant="outline">
                <Link to={`/apps/chat/${endpoint.id}/${managed ? "activity" : "settings"}`}>
                  {managed ? (zh ? "查看活动" : "View activity") : (zh ? "打开连接" : "Open connection")} <ExternalLink />
                </Link>
              </Button>
              {managed && <ChannelSettings endpoint={endpoint} zh={zh} />}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
