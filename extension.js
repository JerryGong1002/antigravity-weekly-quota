'use strict';

const vscode = require('vscode');
const { fetchQuota } = require('./quota-client');
const {
  formatQuotaTable,
  formatReset,
  formatStatus,
  hasResetElapsed,
  nextResetDelayMs,
  normalize,
  percent,
  quotaIndicator,
  shouldRefreshData,
} = require('./quota-ui');

let statusItem;
let refreshTimer;
let resetTimer;
let renderTimer;
let latest;
let refreshPromise;
let lastRefreshFailed = false;

function renderStatus(data, now = Date.now()) {
  const groups = normalize(data.quota);
  const statusText = formatStatus(groups, now);

  statusItem.text = statusText || '⚪ Quota unavailable';
  statusItem.backgroundColor = undefined;

  const tooltip = new vscode.MarkdownString(undefined, true);
  tooltip.supportHtml = true;
  tooltip.appendMarkdown('### Antigravity 5h/Weekly Quota\n\n');
  tooltip.appendMarkdown(`${formatQuotaTable(groups, now)}\n\n`);
  if (groups.some((group) => group.modelQuota)) tooltip.appendMarkdown('Model quota: lowest reported Gemini model balance; window unspecified by server.\n\n');
  if (data.quota.warning) tooltip.appendText(data.quota.warning);
  if (data.account) tooltip.appendMarkdown(`\nPlan: ${data.account}`);
  tooltip.appendMarkdown(`\n\nUpdated: ${new Date(data.fetchedAt).toLocaleTimeString('en-US')} · [Refresh now](command:antigravityWeeklyQuota.refresh)`);
  tooltip.isTrusted = { enabledCommands: ['antigravityWeeklyQuota.refresh'] };
  statusItem.tooltip = tooltip;
  statusItem.show();
}

function renderError(error) {
  statusItem.text = '$(warning) Quota unavailable';
  statusItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  statusItem.tooltip = `Failed to read Antigravity quota: ${error.message}`;
  statusItem.show();
}

function scheduleResetRefresh(context) {
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = undefined;
  }
  const delay = nextResetDelayMs(latest?.quota);
  if (delay !== undefined) {
    resetTimer = setTimeout(() => refresh(context, false), delay);
  }
}

async function readCachedToken(context) {
  try {
    const cached = await context.secrets.get('agyWeeklyQuota.accessToken');
    return cached ? JSON.parse(cached) : undefined;
  } catch {
    return undefined;
  }
}

function refresh(context, notify = false) {
  if (refreshPromise) return refreshPromise;
  if (notify || !latest || lastRefreshFailed) {
    statusItem.text = '$(sync~spin) AG quota';
    statusItem.show();
  }
  refreshPromise = (async () => {
    try {
      const cachedToken = await readCachedToken(context);
      latest = await fetchQuota(context.extensionPath, cachedToken);
      await context.secrets.store('agyWeeklyQuota.accessToken', JSON.stringify(latest.token));
      lastRefreshFailed = false;
      renderStatus(latest);
      scheduleResetRefresh(context);
      if (notify) vscode.window.showInformationMessage('Antigravity quota refreshed.');
    } catch (error) {
      lastRefreshFailed = true;
      renderError(error);
      if (notify) vscode.window.showErrorMessage(`Failed to refresh Antigravity quota: ${error.message}`);
    } finally {
      refreshPromise = undefined;
    }
  })();
  return refreshPromise;
}

function resetDescription(bucket, now) {
  const reset = formatReset(bucket.resetTime, now, bucket.remainingFraction);
  if (reset === 'Ready') return 'Full quota available';
  if (reset === 'Unknown') return 'Reset time unavailable';
  return reset === 'Now' ? 'Resets now' : `Resets in ${reset}`;
}

async function showDetails(context) {
  if (shouldRefreshData(latest)) await refresh(context, false);
  if (!latest) return;
  const now = Date.now();
  const items = [];
  for (const group of normalize(latest.quota)) {
    if (group.modelQuota) {
      for (const model of latest.quota.modelQuotas) items.push({
        label: `${quotaIndicator(percent(model))} ${model.displayName} — ${percent(model)}% model quota remaining`,
        description: `${resetDescription(model, now)}; window unspecified`,
      });
    }
    if (!group.weekly && !group.fiveHour && !group.modelQuota) items.push({ label: `${group.name} — quota not reported` });
    if (group.weekly) {
      items.push({
        label: `${quotaIndicator(percent(group.weekly))} ${group.name} — ${percent(group.weekly)}% weekly remaining`,
        description: `${resetDescription(group.weekly, now)}`,
      });
    }
    if (group.fiveHour) {
      items.push({
        label: `${quotaIndicator(percent(group.fiveHour))} ${group.name} — ${percent(group.fiveHour)}% 5h remaining`,
        description: `${resetDescription(group.fiveHour, now)}`,
      });
    }
  }
  await vscode.window.showQuickPick(items, { title: 'Antigravity 5h/Weekly Quota' });
}

function schedule(context) {
  if (refreshTimer) clearInterval(refreshTimer);
  if (renderTimer) clearInterval(renderTimer);
  const seconds = vscode.workspace
    .getConfiguration('antigravityWeeklyQuota')
    .get('refreshIntervalSeconds', 120);
  refreshTimer = setInterval(() => refresh(context, false), Math.max(60, seconds) * 1000);
  renderTimer = setInterval(() => {
    if (!latest || refreshPromise || lastRefreshFailed) return;
    if (hasResetElapsed(latest.quota, Date.now(), latest.fetchedAt)) {
      refresh(context, false);
      return;
    }
    renderStatus(latest);
  }, 30_000);
}

function activate(context) {
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = 'antigravityWeeklyQuota.showDetails';
  statusItem.name = 'Antigravity 5h/Weekly Quota';
  context.subscriptions.push(
    statusItem,
    vscode.commands.registerCommand('antigravityWeeklyQuota.refresh', () => refresh(context, true)),
    vscode.commands.registerCommand('antigravityWeeklyQuota.showDetails', () => showDetails(context)),
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && shouldRefreshData(latest)) refresh(context, false);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('antigravityWeeklyQuota')) {
        schedule(context);
        if (latest && !lastRefreshFailed) renderStatus(latest);
      }
    })
  );
  schedule(context);
  refresh(context, false);
}

function deactivate() {
  if (refreshTimer) clearInterval(refreshTimer);
  if (resetTimer) clearTimeout(resetTimer);
  if (renderTimer) clearInterval(renderTimer);
}

module.exports = { activate, deactivate };
