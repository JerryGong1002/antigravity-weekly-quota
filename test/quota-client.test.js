'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  API_BASE,
  QUOTA_USER_AGENT,
  candidateAgyPaths,
  fetchQuota,
  pickToken,
} = require('../quota-client');

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

test('API_BASE targets daily-cloudcode-pa host', () => {
  assert.equal(API_BASE, 'https://daily-cloudcode-pa.googleapis.com/v1internal');
  assert.match(QUOTA_USER_AGENT, /^antigravity\/hub\//);
});

test('candidateAgyPaths includes AGY_PATH, local appdata agy, and .gemini fallback', () => {
  const paths = candidateAgyPaths(
    { AGY_PATH: 'C:\\custom\\agy.exe', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
    'C:\\Users\\alice'
  );
  assert.deepEqual(paths, [
    'C:\\custom\\agy.exe',
    path.join('C:\\Users\\alice\\AppData\\Local', 'agy', 'bin', 'agy.exe'),
    path.join('C:\\Users\\alice', '.gemini', 'bin', 'agy.exe'),
  ]);
});

test('pickToken validates expiry, prefers newer credential token, and isolates account switches', () => {
  const now = 1_700_000_000_000;
  const nowSec = Math.floor(now / 1000);

  const expiredCred = { access_token: 'old', refresh_token: 'rt-1', expiry: nowSec - 10 };
  const validCred = { access_token: 'cred-new', refresh_token: 'rt-1', expiry: nowSec + 3600 };
  const validCacheSame = {
    access_token: 'cache-same',
    refresh_token_hash: sha256('rt-1'),
    expiry: nowSec + 1800,
  };
  const validCacheLonger = {
    access_token: 'cache-longer',
    refresh_token_hash: sha256('rt-1'),
    expiry: nowSec + 7200,
  };
  const validCacheOtherAccount = {
    access_token: 'cache-other',
    refresh_token_hash: sha256('rt-2'),
    expiry: nowSec + 7200,
  };
  const legacyCacheNoHash = { access_token: 'legacy', expiry: nowSec + 7200 };

  assert.equal(pickToken(undefined, expiredCred, now), undefined);
  assert.equal(pickToken(validCacheSame, expiredCred, now), validCacheSame);
  assert.equal(pickToken(validCacheSame, validCred, now), validCred);
  assert.equal(pickToken(validCacheLonger, validCred, now), validCacheLonger);
  assert.equal(pickToken(validCacheOtherAccount, expiredCred, now), undefined);
  assert.equal(pickToken(legacyCacheNoHash, expiredCred, now), undefined);
});

test('fetchQuota hits daily endpoints and retries once on HTTP 401 with refreshed token', async () => {
  const nowMs = 1_700_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const calls = [];
  let refreshCalls = 0;

  const cachedToken = {
    access_token: 'revoked-token',
    refresh_token_hash: sha256('rt-1'),
    expiry: nowSec + 1800,
  };
  const credential = {
    token: {
      access_token: 'expired-disk-token',
      refresh_token: 'rt-1',
      expiry: nowSec - 60,
    },
  };

  const result = await fetchQuota('C:\\ext', cachedToken, {
    findAgy: () => 'C:\\Users\\alice\\.gemini\\bin\\agy.exe',
    readCredential: async () => credential,
    now: () => nowMs,
    refreshAccessToken: async (rt, agyPath) => {
      refreshCalls += 1;
      assert.equal(rt, 'rt-1');
      assert.equal(agyPath, 'C:\\Users\\alice\\.gemini\\bin\\agy.exe');
      return {
        access_token: 'fresh-token',
        refresh_token_hash: sha256(rt),
        expiry: nowSec + 3600,
      };
    },
    requestJson: async (url, options) => {
      calls.push({ url, auth: options.headers.Authorization, ua: options.headers['User-Agent'] });
      if (options.headers.Authorization === 'Bearer revoked-token') {
        const err = new Error('Request failed (HTTP 401): Unauthorized');
        err.statusCode = 401;
        throw err;
      }
      if (url.endsWith(':loadCodeAssist')) {
        return { cloudaicompanionProject: 'proj-123', paidTier: { name: 'Google AI Ultra' } };
      }
      if (url.endsWith(':retrieveUserQuotaSummary')) {
        return {
          groups: [
            {
              displayName: 'Gemini Models',
              buckets: [{ window: 'weekly', remainingFraction: 0.97, resetTime: '2026-11-21T10:12:30Z' }],
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  assert.equal(refreshCalls, 1);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist');
  assert.equal(calls[0].ua, QUOTA_USER_AGENT);
  assert.equal(calls[1].url, 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist');
  assert.equal(calls[1].auth, 'Bearer fresh-token');
  assert.equal(calls[2].url, 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary');
  assert.equal(result.account, 'Google AI Ultra');
  assert.equal(result.token.access_token, 'fresh-token');
  assert.equal(result.fetchedAt, nowMs);
});

test('fetchQuota falls back to daily fetchAvailableModels and surfaces 401 after refresh', async () => {
  const nowMs = 1_700_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const credential = {
    token: { access_token: 'valid', refresh_token: 'rt-1', expiry: nowSec + 3600 },
  };

  const fallbackResult = await fetchQuota('C:\\ext', undefined, {
    findAgy: () => 'agy.exe',
    readCredential: async () => credential,
    now: () => nowMs,
    requestJson: async (url) => {
      if (url.endsWith(':loadCodeAssist')) return { cloudaicompanionProject: 'proj-1' };
      if (url.endsWith(':retrieveUserQuotaSummary')) return { groups: [] };
      if (url.endsWith(':fetchAvailableModels')) {
        return {
          models: {
            'gemini-4-hydrogen': { displayName: 'Gemini 4 Hydrogen', quotaInfo: { remainingFraction: 0.95 } },
          },
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });
  assert.equal(fallbackResult.quota.modelQuotas.length, 1);
  assert.equal(fallbackResult.quota.modelQuotas[0].id, 'gemini-4-hydrogen');

  await assert.rejects(
    fetchQuota('C:\\ext', undefined, {
      findAgy: () => 'agy.exe',
      readCredential: async () => ({
        token: { access_token: 'expired', refresh_token: 'rt-1', expiry: nowSec - 10 },
      }),
      now: () => nowMs,
      refreshAccessToken: async () => ({ access_token: 'still-bad', expiry: nowSec + 3600 }),
      requestJson: async () => {
        const err = new Error('Request failed (HTTP 401): still unauthorized');
        err.statusCode = 401;
        throw err;
      },
    }),
    /HTTP 401/
  );
});
