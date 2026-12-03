import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useVenueConfig } from "@/hooks/use-venue-config";
import { useT } from "@/i18n";
import { formatExpiry, useDemoStatus } from "@/lib/demo";
import { refusesOutsideBookings } from "@/lib/venue-config";

export function CopyButton({ text, label, copiedMessage }: { text: string; label: string; copiedMessage: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      toast.error(t("setup.keys.copyFailed"));
      return;
    }
    setCopied(true);
    toast.success(copiedMessage);
  }

  return (
    <Button variant="outline" size="icon" aria-label={label} onClick={copy}>
      {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
    </Button>
  );
}

// The origin serves /v1 for the app itself (Caddy in production, the Vite proxy in development), so the
// MCP server can use the same address.
function mcpConfigs(key: string, origin: string) {
  const env = { OPENCOVERS_API_KEY: key, OPENCOVERS_BASE_URL: origin };
  const server = { command: "npx", args: ["-y", "@opencovers/mcp"], env };
  const flags = Object.entries(env).map(([name, value]) => `--env ${name}=${value}`);
  return {
    desktop: JSON.stringify({ mcpServers: { opencovers: server } }, null, 2),
    // `--env` takes several values, so the server name has to come before it.
    code: ["claude mcp add opencovers", ...flags, "--", server.command, ...server.args].join(" "),
  };
}

function Snippet({
  title,
  help,
  text,
  copyLabel,
  copiedMessage,
}: {
  title: string;
  help: string;
  text: string;
  copyLabel: string;
  copiedMessage: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">{title}</h4>
        <CopyButton text={text} label={copyLabel} copiedMessage={copiedMessage} />
      </div>
      <p className="text-sm text-muted-foreground">{help}</p>
      <pre className="rounded-md bg-muted px-3 py-2 text-xs whitespace-pre-wrap wrap-anywhere">
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function McpSetup({ venueId, apiKey }: { venueId: string; apiKey: string }) {
  const t = useT();
  const demo = useDemoStatus();
  const venueOff = refusesOutsideBookings(useVenueConfig(venueId).data);
  const { desktop, code } = mcpConfigs(apiKey, window.location.origin);

  return (
    <section aria-labelledby="mcp-setup-title" className="space-y-4 border-t pt-4">
      <div className="space-y-2">
        <h3 id="mcp-setup-title" className="font-medium">
          {t("setup.mcp.title")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("setup.mcp.requirements")}</p>
        {venueOff ? (
          <p role="status" className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            {t("setup.mcp.acceptingOff")}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t("setup.mcp.accepting")}</p>
        )}
        {demo?.venueId === venueId && demo.expiresAt && (
          <p className="text-sm text-muted-foreground">
            {t("setup.mcp.demo", { date: formatExpiry(demo.expiresAt) })}
          </p>
        )}
      </div>
      <Snippet
        title="Claude Desktop" // i18n-ok
        help={t("setup.mcp.desktopHelp")}
        text={desktop}
        copyLabel={t("setup.mcp.copyDesktop")}
        copiedMessage={t("setup.mcp.desktopCopied")}
      />
      <Snippet
        title="Claude Code" // i18n-ok
        help={t("setup.mcp.codeHelp")}
        text={code}
        copyLabel={t("setup.mcp.copyCode")}
        copiedMessage={t("setup.mcp.codeCopied")}
      />
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t("setup.mcp.venueId")}</p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 break-all rounded-md bg-muted px-3 py-2 text-xs">{venueId}</code>
          <CopyButton text={venueId} label={t("setup.mcp.copyVenueId")} copiedMessage={t("setup.mcp.venueIdCopied")} />
        </div>
      </div>
    </section>
  );
}
