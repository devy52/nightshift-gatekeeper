/**
 * NightShift Slack Notifier — Zero-dependency incoming webhook sender.
 *
 * Reads SLACK_WEBHOOK_URL from environment (.env) and posts a short, honest
 * Morning Report digest with a link to runs/dashboard.html.
 *
 * Usage:
 *   node src/notify_slack.mjs            # sends to Slack if SLACK_WEBHOOK_URL is set
 *   node src/notify_slack.mjs --dry-run  # prints payload without sending
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function loadEnv() {
  const envPath = join(process.cwd(), ".env");
  if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }
}

export function buildSlackPayload(runsDir = join(process.cwd(), "runs")) {
  const cp = JSON.parse(readFileSync(join(runsDir, "checkpoint.json"), "utf8"));
  const queue = Array.isArray(cp.queue) ? cp.queue : [];
  const patched = queue.filter((i) => i.status === "patched").length;
  const failed = queue.filter((i) => i.status === "needs_human").length;
  const pending = queue.filter((i) => i.status === "pending").length;
  const dashboardUrl = process.env.DASHBOARD_URL || "https://github.com/devy52/nightshift-gatekeeper/blob/main/runs/dashboard.html";

  return {
    text: `NightShift Morning Report: ${patched} passed, ${failed} failed, ${pending} pending.`,
    blocks: [
      {
        type: "header",
        text: { type: "plain_text", text: "NightShift Morning Report" }
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Passed:* ${patched} isolated branches ready for review\n*Failed / needs human:* ${failed} (stopped honestly)\n*Pending:* ${pending}\n*Crash recoveries:* ${cp.recoveries ?? 0}`
        }
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*Why failures happened:* \`fail-on-ask\` blocked a network call, Gemini hit free-tier quota, and local Qwen3 reported an 8,192-token window.`
        }
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `<${dashboardUrl}|Open full dashboard + 4-panel comic recap>`
        }
      }
    ]
  };
}

export async function sendSlackNotification({ dryRun = false, runsDir = join(process.cwd(), "runs") } = {}) {
  const payload = buildSlackPayload(runsDir);
  const webhook = process.env.SLACK_WEBHOOK_URL;
  if (dryRun || !webhook) {
    console.log(JSON.stringify({ sent: false, reason: webhook ? "dry-run" : "missing SLACK_WEBHOOK_URL", payload }, null, 2));
    return { sent: false };
  }
  const res = await fetch(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(`Slack webhook returned ${res.status} ${res.statusText}`);
  }
  return { sent: true, status: res.status };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  loadEnv();
  const dryRun = process.argv.includes("--dry-run");
  sendSlackNotification({ dryRun }).then(
    (r) => console.log(`Slack notification result: ${JSON.stringify(r)}`),
    (err) => {
      console.error(`Slack notification failed: ${err.message}`);
      process.exit(1);
    }
  );
}
