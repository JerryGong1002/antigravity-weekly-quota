'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hasResetElapsed, nextResetDelayMs, shouldRefreshData } = require('../quota-ui');

test('hasResetElapsed triggers only when reset crosses after fetchedAt', () => {
  const fetchedAt = Date.parse('2026-11-14T10:00:00Z');
  const quota = {
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: 'weekly', remainingFraction: 0.9, resetTime: '2026-11-21T10:00:00Z' },
          { window: '5h', remainingFraction: 0.8, resetTime: '2026-11-14T10:15:00Z' },
        ],
      },
      {
        displayName: 'Gemini 4 Argon',
        disabled: true,
        buckets: [
          {
            bucketId: 'gemini-argon-wtu-weekly',
            window: 'weekly',
            disabled: true,
            remainingFraction: 0.5,
            resetTime: '2026-11-14T10:05:00Z',
          },
        ],
      },
    ],
  };

  // Disabled Argon reset at 10:05 should be ignored; 5h reset is at 10:15.
  assert.equal(hasResetElapsed(quota, Date.parse('2026-11-14T10:14:59Z'), fetchedAt), false);
  assert.equal(hasResetElapsed(quota, Date.parse('2026-11-14T10:15:00Z'), fetchedAt), true);

  // If the server still reported 10:15 when fetched at 10:16, do not spin-refresh.
  assert.equal(
    hasResetElapsed(quota, Date.parse('2026-11-14T10:17:00Z'), Date.parse('2026-11-14T10:16:00Z')),
    false
  );
});

test('hasResetElapsed inspects fallback modelQuota when summary buckets are absent', () => {
  const fetchedAt = Date.parse('2026-11-14T10:00:00Z');
  const quota = {
    groups: [],
    modelQuotas: [
      { id: 'gemini-pro', displayName: 'Gemini Pro', remainingFraction: 0.5, resetTime: '2026-11-14T10:10:00Z' },
    ],
  };

  assert.equal(hasResetElapsed(quota, Date.parse('2026-11-14T10:09:59Z'), fetchedAt), false);
  assert.equal(hasResetElapsed(quota, Date.parse('2026-11-14T10:10:01Z'), fetchedAt), true);
});

test('nextResetDelayMs chooses earliest upcoming reset with grace and cap', () => {
  const now = Date.parse('2026-11-14T10:00:00Z');
  const quota = {
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: 'weekly', remainingFraction: 0.9, resetTime: '2026-11-21T10:00:00Z' },
          { window: '5h', remainingFraction: 0.8, resetTime: '2026-11-14T10:01:00Z' },
        ],
      },
      {
        displayName: 'Claude and GPT models',
        buckets: [
          { window: '5h', remainingFraction: 0.7, resetTime: '2026-11-14T09:55:00Z' },
        ],
      },
    ],
  };

  assert.equal(nextResetDelayMs(quota, now, 3000), 63_000);
  assert.equal(nextResetDelayMs(quota, now, 3000, 30_000), 30_000);
  assert.equal(nextResetDelayMs({ groups: [{ displayName: 'Claude and GPT models', buckets: [{ window: '5h', resetTime: '2026-11-14T09:55:00Z' }] }] }, now), undefined);
});

test('shouldRefreshData refreshes immediately after reset or after minAgeMs', () => {
  const fetchedAt = Date.parse('2026-11-14T10:00:00Z');
  const snapshot = {
    fetchedAt,
    quota: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ window: '5h', remainingFraction: 0.8, resetTime: '2026-11-14T10:00:10Z' }],
        },
      ],
    },
  };

  assert.equal(shouldRefreshData(undefined, fetchedAt), true);
  assert.equal(shouldRefreshData(snapshot, Date.parse('2026-11-14T10:00:05Z'), 30_000), false);
  // Reset elapsed after just 10s (< minAgeMs=30s) still triggers immediate refresh.
  assert.equal(shouldRefreshData(snapshot, Date.parse('2026-11-14T10:00:11Z'), 30_000), true);

  const stableSnapshot = {
    fetchedAt,
    quota: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ window: '5h', remainingFraction: 0.8, resetTime: '2026-11-14T15:00:00Z' }],
        },
      ],
    },
  };
  assert.equal(shouldRefreshData(stableSnapshot, fetchedAt + 29_999, 30_000), false);
  assert.equal(shouldRefreshData(stableSnapshot, fetchedAt + 30_000, 30_000), true);
});
