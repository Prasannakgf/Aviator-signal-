'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createHandler,
  escapeHtml,
  formatDateTime,
  formatTelegramMessage,
  validateAndNormalizePayload,
} = require('../netlify/functions/send-telegram');

const {
  extractSignalPayload,
  isCompleteSignal,
  computeFingerprint,
  initBridge,
} = require('../public/telegram-bridge');

function samplePayload(overrides = {}) {
  return {
    idempotencyKey: 'key-001',
    statusHeading: '🔒 SIGNAL LOCKED & SECURED',
    targetMultiplier: '3.29x',
    signalTime: '04:01:25',
    countdownText: '⏳ Signal activates in ~44 seconds (04:01:25)',
    accuracyRate: '90.4%',
    confidence: '90%',
    dominantPhase: '🚀 High Multiplier Wave (Spiky)',
    sessionId: '#AV-2026-08-01',
    timetable: [
      { time: '04:04:43', multiplier: '5.07x', risk: 'Balanced', probability: '91.4%' },
      { time: '04:07:16', multiplier: '4.21x', risk: 'Balanced', probability: '89.0%' },
      { time: '04:10:32', multiplier: '5.3x', risk: 'Balanced', probability: '91.6%' },
      { time: '04:13:10', multiplier: '5.85x', risk: 'Balanced', probability: '91.1%' },
    ],
    inputs: {
      crashHistory: '1.23, 2.45, 1.05, 5.80, 1.12, 14.20, 1.50',
      riskMode: 'Balanced (2x – 5x)',
      volatility: 'Medium (Normal)',
    },
    generatedAt: '2026-12-27T04:00:41.000Z',
    ...overrides,
  };
}

function makeCache() {
  return {
    seenByKey: new Map(),
    seenByFingerprint: new Map(),
    inFlightByFingerprint: new Map(),
  };
}

function makeEvent(body, overrides = {}) {
  return {
    httpMethod: 'POST',
    headers: {
      host: 'astounding-boba-26b297.netlify.app',
      origin: 'https://astounding-boba-26b297.netlify.app',
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...overrides,
  };
}

function mockResponse(status, jsonObj) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(jsonObj);
    },
  };
}

test('formatTelegramMessage sends only clean Signal x, Time, and generation timestamp with HTML escaping', () => {
  const { data, error } = validateAndNormalizePayload(
    samplePayload({
      targetMultiplier: '3.29<x>&',
      signalTime: '04:01:25',
    }),
    () => Date.parse('2026-12-27T04:00:41.000Z')
  );
  assert.equal(error, undefined);

  const msg = formatTelegramMessage(data, 'Asia/Kolkata');
  assert.match(msg, /Signal:.*3\.29&lt;x&gt;&amp;/);
  assert.match(msg, /Time:.*04:01:25 IST/);
  assert.match(msg, /Generated:.*2026-12-27 09:30:41 IST/);
  assert.ok(!msg.includes('Asia/Kolkata'));
  // Extra fields should NOT appear in the minimal format.
  assert.ok(!msg.includes('90.4%'));
  assert.ok(!msg.includes('5.07x'));
  assert.ok(!msg.includes('#AV-2026-08-01'));
  assert.ok(!msg.includes('Scheduled Signal Timetable'));
  assert.equal(escapeHtml('<a&b>'), '&lt;a&amp;b&gt;');
  assert.equal(formatDateTime('2026-12-27T04:00:41Z', 'UTC'), '2026-12-27 04:00:41 UTC');
  assert.equal(formatDateTime('2026-12-27T04:00:41Z', 'Asia/Kolkata'), '2026-12-27 09:30:41 IST');

  // Explicit UTC timezone
  const utcMsg = formatTelegramMessage(data, 'UTC');
  assert.match(utcMsg, /Time:.*04:01:25 UTC/);
  assert.match(utcMsg, /Generated:.*2026-12-27 04:00:41 UTC/);
});

test('sends ready alert, waits 1s, sends signal once, and skips duplicates by key and content fingerprint', async () => {
  const sentMessages = [];
  const sleepDelays = [];
  let capturedUrl = '';
  let capturedBody = null;

  const handler = createHandler({
    cache: makeCache(),
    getEnv: () => ({
      TELEGRAM_BOT_TOKEN: '123456:FAKE_TEST_TOKEN_0000000000000000',
      TELEGRAM_CHANNEL_ID: '@test_channel',
    }),
    nowFn: () => Date.parse('2026-12-27T04:00:42.000Z'),
    sleepImpl: async (ms) => {
      sleepDelays.push(ms);
    },
    fetchImpl: async (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body);
      sentMessages.push(capturedBody.text);
      return mockResponse(200, {
        ok: true,
        result: {
          message_id: sentMessages.length === 1 ? 76 : 77,
          chat: { id: -100999 },
          date: 1798344042,
        },
      });
    },
  });

  // First call sends alert + waits 1000ms + sends signal.
  const res1 = await handler(makeEvent(samplePayload()));
  assert.equal(res1.statusCode, 200);
  const body1 = JSON.parse(res1.body);
  assert.equal(body1.ok, true);
  assert.equal(body1.status, 'sent');
  assert.equal(body1.alertMessageId, 76);
  assert.equal(body1.messageId, 77);
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[0], '🛎️ GET READY FOR THE SIGNAL ‼️🚨');
  assert.match(sentMessages[1], /Signal:.*3\.29x/);
  assert.deepEqual(sleepDelays, [1000]);
  assert.equal(capturedUrl, 'https://api.telegram.org/bot123456:FAKE_TEST_TOKEN_0000000000000000/sendMessage');
  assert.equal(capturedBody.chat_id, '@test_channel');
  assert.equal(capturedBody.parse_mode, 'HTML');

  // Same idempotency key is skipped (no extra alert or signal).
  const res2 = await handler(makeEvent(samplePayload()));
  const body2 = JSON.parse(res2.body);
  assert.equal(body2.status, 'duplicate_skipped');
  assert.equal(body2.reason, 'idempotency_key');
  assert.equal(sentMessages.length, 2);

  // Different idempotency key but identical signal content is also skipped.
  const res3 = await handler(makeEvent(samplePayload({ idempotencyKey: 'key-002' })));
  const body3 = JSON.parse(res3.body);
  assert.equal(body3.status, 'duplicate_skipped');
  assert.equal(body3.reason, 'content_fingerprint');
  assert.equal(sentMessages.length, 2);
});

test('coalesces concurrent duplicate requests so alert and signal are each sent only once', async () => {
  let telegramCalls = 0;
  const handler = createHandler({
    cache: makeCache(),
    getEnv: () => ({
      TELEGRAM_BOT_TOKEN: '123456:FAKE_TEST_TOKEN_0000000000000000',
      TELEGRAM_CHANNEL_ID: '@test_channel',
    }),
    nowFn: () => Date.parse('2026-12-27T04:00:42.000Z'),
    sleepImpl: async () => {},
    fetchImpl: async () => {
      telegramCalls++;
      await new Promise((r) => setTimeout(r, 20));
      return mockResponse(200, {
        ok: true,
        result: { message_id: 98 + telegramCalls, chat: { id: -100999 } },
      });
    },
  });

  const [a, b] = await Promise.all([
    handler(makeEvent(samplePayload({ idempotencyKey: 'race-1' }))),
    handler(makeEvent(samplePayload({ idempotencyKey: 'race-2' }))),
  ]);

  assert.equal(telegramCalls, 2);
  const statuses = [JSON.parse(a.body).status, JSON.parse(b.body).status].sort();
  assert.deepEqual(statuses, ['duplicate_skipped', 'sent']);
});

test('rejects incomplete payloads, wrong methods, and missing secrets without leaking tokens', async () => {
  let telegramCalls = 0;
  const handler = createHandler({
    cache: makeCache(),
    getEnv: () => ({
      TELEGRAM_BOT_TOKEN: '123456:FAKE_TEST_TOKEN_0000000000000000',
      TELEGRAM_CHANNEL_ID: '@test_channel',
    }),
    fetchImpl: async () => {
      telegramCalls++;
      return mockResponse(200, { ok: true, result: { message_id: 1 } });
    },
  });

  const getRes = await handler({ httpMethod: 'GET', headers: {} });
  assert.equal(getRes.statusCode, 405);

  const resetStateRes = await handler(
    makeEvent(samplePayload({ targetMultiplier: '--', statusHeading: 'READY FOR SCAN' }))
  );
  assert.equal(resetStateRes.statusCode, 400);

  const crossOriginRes = await handler(
    makeEvent(samplePayload(), { headers: { host: 'mysite.netlify.app', origin: 'https://evil.example' } })
  );
  assert.equal(crossOriginRes.statusCode, 403);

  const missingEnvHandler = createHandler({
    cache: makeCache(),
    getEnv: () => ({}),
    fetchImpl: async () => mockResponse(200, { ok: true }),
  });
  const missingEnvRes = await missingEnvHandler(makeEvent(samplePayload()));
  assert.equal(missingEnvRes.statusCode, 500);
  assert.equal(telegramCalls, 0);
});

test('retries transient 429/500 errors and redacts bot tokens on permanent failure', async () => {
  let calls = 0;
  const retryHandler = createHandler({
    cache: makeCache(),
    getEnv: () => ({
      TELEGRAM_BOT_TOKEN: '123456:SECRET_SHOULD_NOT_LEAK_1234567890',
      TELEGRAM_CHANNEL_ID: '@test_channel',
    }),
    sleepImpl: async () => {},
    fetchImpl: async () => {
      calls++;
      if (calls === 1) {
        return mockResponse(429, { ok: false, description: 'Too Many Requests', parameters: { retry_after: 1 } });
      }
      return mockResponse(200, { ok: true, result: { message_id: 100 + calls, chat: { id: '@test_channel' } } });
    },
  });

  const okRes = await retryHandler(makeEvent(samplePayload()));
  assert.equal(okRes.statusCode, 200);
  assert.equal(calls, 3); // 1 failed 429 alert attempt + 1 retried alert + 1 signal
  assert.equal(JSON.parse(okRes.body).status, 'sent');

  const failHandler = createHandler({
    cache: makeCache(),
    getEnv: () => ({
      TELEGRAM_BOT_TOKEN: '123456:SECRET_SHOULD_NOT_LEAK_1234567890',
      TELEGRAM_CHANNEL_ID: '@test_channel',
    }),
    sleepImpl: async () => {},
    fetchImpl: async () =>
      mockResponse(403, {
        ok: false,
        description: 'Forbidden: bot123456:SECRET_SHOULD_NOT_LEAK_1234567890 is not an admin',
      }),
  });
  const failRes = await failHandler(makeEvent(samplePayload({ idempotencyKey: 'fail-1' })));
  assert.equal(failRes.statusCode, 502);
  assert.ok(!failRes.body.includes('SECRET_SHOULD_NOT_LEAK'));
  assert.match(JSON.parse(failRes.body).error, /Admin/);
});

test('client bridge ignores DOMContentLoaded auto-start and sends only after user Generate click finishes', async () => {
  const listeners = new Map();
  let observerCallback = null;
  const elements = {
    analyzeBtn: {
      disabled: false,
      addEventListener(type, fn) {
        listeners.set(`analyzeBtn:${type}`, fn);
      },
    },
    resetBtn: {
      addEventListener(type, fn) {
        listeners.set(`resetBtn:${type}`, fn);
      },
    },
    signalStatusHeading: { textContent: 'READY FOR SCAN' },
    targetMultiplier: { textContent: '--' },
    signalTimeDisplay: { textContent: '--:--:--' },
    countdownTimerText: { textContent: 'Awaiting generation…' },
    accuracyRate: { textContent: '88.5%' },
    confidenceVal: { textContent: '0%' },
    dominantPhase: { textContent: 'Awaiting Data…' },
    crashHistory: { value: '1.23, 2.45' },
    riskMode: { value: 'balanced', selectedIndex: 0, options: [{ text: 'Balanced (2x – 5x)' }] },
    volatility: { value: 'medium', selectedIndex: 0, options: [{ text: 'Medium (Normal)' }] },
    timetableBody: {
      querySelectorAll() {
        return [
          {
            querySelectorAll() {
              return [
                { textContent: ' 04:04:43 ' },
                { textContent: '5.07x' },
                { textContent: 'Balanced' },
                { textContent: '91.4%' },
              ];
            },
          },
        ];
      },
    },
  };

  const doc = {
    body: { textContent: 'Session ID: #AV-2026-08-01' },
    getElementById: (id) => elements[id] || null,
    querySelector: (sel) => (sel.includes('resetAnalyzer') ? elements.resetBtn : null),
  };

  const sentBodies = [];
  const storageMap = new Map();
  const storage = {
    getItem: (k) => storageMap.get(k) || null,
    setItem: (k, v) => storageMap.set(k, v),
  };

  class FakeMutationObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
  }

  const fakeWin = {
    MutationObserver: FakeMutationObserver,
    setTimeout: (fn) => {
      fn();
    },
    dispatchEvent() {},
  };

  initBridge({
    document: doc,
    window: fakeWin,
    storage,
    fetchImpl: async (_url, init) => {
      sentBodies.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, status: 'sent', messageId: 12 };
        },
      };
    },
  });

  // 1. Simulate DOMContentLoaded auto-start (no user click): must NOT send!
  elements.analyzeBtn.disabled = true;
  observerCallback();
  elements.signalStatusHeading.textContent = '🔒 SIGNAL LOCKED & SECURED';
  elements.targetMultiplier.textContent = '2.50x';
  elements.signalTimeDisplay.textContent = '04:02:00';
  elements.confidenceVal.textContent = '89%';
  elements.dominantPhase.textContent = '📈 Rising Consolidation';
  elements.analyzeBtn.disabled = false;
  observerCallback();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentBodies.length, 0);

  // 2. Simulate user click -> Reset before completion: must NOT send!
  listeners.get('analyzeBtn:click')();
  elements.analyzeBtn.disabled = true;
  observerCallback();
  listeners.get('resetBtn:click')();
  elements.analyzeBtn.disabled = false;
  observerCallback();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentBodies.length, 0);

  // 3. Simulate real user click -> completed generation: MUST send exactly once!
  listeners.get('analyzeBtn:click')();
  elements.analyzeBtn.disabled = true;
  observerCallback();
  elements.targetMultiplier.textContent = '3.29x';
  elements.signalTimeDisplay.textContent = '04:05:10';
  elements.analyzeBtn.disabled = false;
  observerCallback();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].targetMultiplier, '3.29x');
  assert.equal(sentBodies[0].sessionId, '#AV-2026-08-01');
  assert.equal(sentBodies[0].timetable[0].multiplier, '5.07x');

  // 4. Verify extracted payload helper + fingerprint stability + duplicate suppression.
  const extracted = extractSignalPayload(doc, '2026-12-27T04:05:00.000Z');
  assert.equal(isCompleteSignal(extracted), true);
  assert.equal(computeFingerprint(extracted), computeFingerprint(extracted));

  listeners.get('analyzeBtn:click')();
  elements.analyzeBtn.disabled = true;
  observerCallback();
  elements.analyzeBtn.disabled = false; // identical result
  observerCallback();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentBodies.length, 1);
});
