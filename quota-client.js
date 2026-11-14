'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Active Antigravity clients (IDE, Hub, and language server) query the daily
// host; cloudcode-pa.googleapis.com lags behind quota resets and omits newer models.
const API_BASE = 'https://daily-cloudcode-pa.googleapis.com/v1internal';
const OAUTH_URL = 'https://oauth2.googleapis.com/token';
// Legacy client identities omit newer quota groups. Hub 2.25.0 was verified
// against both hosts to return shared Gemini and separate Argon buckets.
const QUOTA_USER_AGENT = 'antigravity/hub/2.25.0 windows/amd64';
const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

function candidateAgyPaths(env = process.env, homeDir = os.homedir()) {
  return [
    env.AGY_PATH,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
    homeDir && path.join(homeDir, '.gemini', 'bin', 'agy.exe'),
  ].filter(Boolean);
}

function findAgy() {
  const candidates = candidateAgyPaths();
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) {
    throw new Error('agy.exe was not found. Install Antigravity CLI first.');
  }
  return found;
}

async function readCredential(extensionPath) {
  const script = path.join(extensionPath, 'scripts', 'read-agy-credential.ps1');
  const stdout = await execFileAsync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 15000 }
  );
  const credential = JSON.parse(stdout.replace(/^\uFEFF/, ''));
  if (!credential.token) {
    throw new Error('The agy credential does not contain a token.');
  }
  return credential;
}

function expiryEpoch(value) {
  if (typeof value === 'number') {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) return expiryEpoch(Number(value));
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return Math.floor(parsed / 1000);
  }
  return 0;
}

function tokenIsValid(token, now = Date.now()) {
  return Boolean(token && token.access_token && expiryEpoch(token.expiry) > Math.floor(now / 1000) + 60);
}

function refreshTokenKey(token) {
  if (!token) return undefined;
  if (token.refresh_token_hash) return token.refresh_token_hash;
  if (token.refresh_token) {
    return crypto.createHash('sha256').update(String(token.refresh_token)).digest('hex');
  }
  return undefined;
}

function pickToken(cachedToken, credentialToken, now = Date.now()) {
  const credValid = tokenIsValid(credentialToken, now);
  const cachedKey = refreshTokenKey(cachedToken);
  const credKey = refreshTokenKey(credentialToken);
  const cacheMatchesCred = Boolean(cachedKey && credKey && cachedKey === credKey);
  const cacheValid = tokenIsValid(cachedToken, now) && cacheMatchesCred;

  if (credValid && cacheValid) {
    return expiryEpoch(credentialToken.expiry) >= expiryEpoch(cachedToken.expiry)
      ? credentialToken
      : cachedToken;
  }
  if (credValid) return credentialToken;
  if (cacheValid) return cachedToken;
  return undefined;
}

function requestJson(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, { method, headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try {
          data = text ? JSON.parse(text) : {};
        } catch {
          reject(new Error(`The server returned invalid JSON (HTTP ${response.statusCode}).`));
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const message = data.error && data.error.message ? data.error.message : text;
          const error = new Error(`Request failed (HTTP ${response.statusCode}): ${message}`);
          error.statusCode = response.statusCode;
          reject(error);
          return;
        }
        resolve(data);
      });
    });
    request.setTimeout(15000, () => request.destroy(new Error('The quota request timed out.')));
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

function clientSecretsFromBinary(agyPath) {
  const binary = fs.readFileSync(agyPath).toString('latin1');
  return [...new Set(binary.match(/GOCSPX-[A-Za-z0-9_-]{28}/g) || [])];
}

async function refreshAccessToken(refreshToken, agyPath, httpRequest = requestJson) {
  if (!refreshToken) throw new Error('The agy credential has no refresh token. Sign in to agy again.');
  const secrets = clientSecretsFromBinary(agyPath);
  if (!secrets.length) throw new Error('OAuth client information could not be read from the installed agy binary.');

  let lastError;
  for (const secret of secrets) {
    const form = new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: secret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString();
    try {
      const response = await httpRequest(OAUTH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(form),
        },
        body: form,
      });
      if (response.access_token) {
        return {
          access_token: response.access_token,
          refresh_token_hash: refreshTokenKey({ refresh_token: response.refresh_token || refreshToken }),
          expiry: Math.floor(Date.now() / 1000) + (response.expires_in || 3600),
        };
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Failed to refresh the agy OAuth token.');
}

async function agyVersion(agyPath) {
  try {
    const output = await execFileAsync(agyPath, ['--version'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
    });
    const match = output.match(/\d+\.\d+\.\d+/);
    return match ? match[0] : '1.0.9';
  } catch {
    return '1.0.9';
  }
}

function isUnauthorized(error) {
  return error?.statusCode === 401 || /\(HTTP 401\)/.test(error?.message || '');
}

function makeHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': QUOTA_USER_AGENT,
  };
}

async function fetchQuotaSnapshot(accessToken, httpRequest) {
  const headers = makeHeaders(accessToken);
  const account = await httpRequest(`${API_BASE}:loadCodeAssist`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } }),
  });
  if (!account.cloudaicompanionProject) {
    throw new Error('Cloud Code did not return a quota project.');
  }

  const quota = await httpRequest(`${API_BASE}:retrieveUserQuotaSummary`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ project: account.cloudaicompanionProject }),
  });
  if (!Array.isArray(quota.groups)) {
    throw new Error('The quota response does not contain groups.');
  }

  if (!quota.groups.some((group) => /gemini/i.test(group.displayName || '') && !/argon/i.test(group.displayName || '') && group.buckets?.length)) {
    try {
      const models = await httpRequest(`${API_BASE}:fetchAvailableModels`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project: account.cloudaicompanionProject }),
      });
      quota.modelQuotas = Object.entries(models.models || {})
        .filter(([id, model]) => /gemini/i.test(`${id} ${model.displayName || ''}`))
        .filter(([id, model]) => !/argon/i.test(`${id} ${model.displayName || ''}`))
        .filter(([, model]) => Number.isFinite(model.quotaInfo?.remainingFraction))
        .map(([id, model]) => ({ id, displayName: model.displayName || id, ...model.quotaInfo }));
      if (!quota.modelQuotas.length) quota.warning = 'Gemini quota was not reported by the server.';
    } catch {
      quota.warning = 'Gemini model quota lookup failed. Refresh to retry.';
    }
  }

  return {
    quota,
    account: account.paidTier?.name || account.currentTier?.name || '',
  };
}

async function fetchQuota(extensionPath, cachedToken, deps = {}) {
  const findAgyFn = deps.findAgy || findAgy;
  const readCredentialFn = deps.readCredential || readCredential;
  const httpRequest = deps.requestJson || requestJson;
  const nowFn = deps.now || (() => Date.now());
  const refreshTokenFn = deps.refreshAccessToken || ((rt, agyPath) => refreshAccessToken(rt, agyPath, httpRequest));

  const agyPath = findAgyFn();
  const credential = await readCredentialFn(extensionPath);
  let token = pickToken(cachedToken, credential.token, nowFn());
  let refreshed = false;
  if (!token) {
    token = await refreshTokenFn(credential.token.refresh_token, agyPath);
    refreshed = true;
  }

  let snapshot;
  try {
    snapshot = await fetchQuotaSnapshot(token.access_token, httpRequest);
  } catch (error) {
    if (refreshed || !isUnauthorized(error)) throw error;
    token = await refreshTokenFn(credential.token.refresh_token, agyPath);
    snapshot = await fetchQuotaSnapshot(token.access_token, httpRequest);
  }

  return {
    quota: snapshot.quota,
    token,
    account: snapshot.account,
    fetchedAt: nowFn(),
  };
}

module.exports = {
  API_BASE,
  QUOTA_USER_AGENT,
  candidateAgyPaths,
  expiryEpoch,
  fetchQuota,
  pickToken,
  tokenIsValid,
};

if (require.main === module) {
  fetchQuota(__dirname)
    .then(({ quota, account }) => {
      const safe = {
        account,
        modelQuotas: quota.modelQuotas,
        warning: quota.warning,
        groups: quota.groups.map((group) => ({
          displayName: group.displayName,
          buckets: (group.buckets || []).map((bucket) => ({
            displayName: bucket.displayName,
            window: bucket.window,
            remainingFraction: bucket.remainingFraction,
            resetTime: bucket.resetTime,
          })),
        })),
      };
      process.stdout.write(JSON.stringify(safe, null, 2));
    })
    .catch((error) => {
      process.stderr.write(`${error.stack || error.message}\n`);
      process.exitCode = 1;
    });
}
