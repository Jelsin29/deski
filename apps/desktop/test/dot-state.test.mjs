import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createDotState } from '../src/main/dot-state.ts';

const offlineFailure = { ok: false, error: { kind: 'offline', status: null, detail: null } };
const timeoutFailure = { ok: false, error: { kind: 'timeout', status: null, detail: null } };
const failed = { ok: false, error: { kind: 'failed', status: 500, detail: null } };
const reply = { ok: true, data: { chat_id: 'c', message_id: 'm', message: 'hi' } };
const healthy = { ok: true, data: { status: 'ok' } };

function setup({ attended = false } = {}) {
  const changes = [];
  const options = { attended };
  const tracker = createDotState({ isAttended: () => options.attended, onChange: (state) => changes.push(state) });
  return { tracker, changes, options };
}

test('starts idle without announcing anything', () => {
  const { tracker, changes } = setup();

  assert.deepEqual(tracker.get(), { kind: 'idle', unread: 0 });
  assert.deepEqual(changes, []);
});

test('is working while a reply streams and returns to idle when someone was watching', () => {
  const { tracker, changes, options } = setup({ attended: true });

  tracker.streamStarted();
  options.attended = true;
  tracker.streamSettled(reply);

  assert.deepEqual(changes, [{ kind: 'working', unread: 0 }, { kind: 'idle', unread: 0 }]);
});

test('stays working until the last of several concurrent streams settles', () => {
  const { tracker, changes, options } = setup({ attended: true });

  tracker.streamStarted();
  tracker.streamStarted();
  tracker.streamSettled(reply);
  assert.equal(tracker.get().kind, 'working');
  tracker.streamSettled(reply);

  assert.equal(tracker.get().kind, 'idle');
  assert.equal(changes.length, 2);
  assert.equal(options.attended, true);
});

test('counts a reply nobody was there to see and clears the count when acknowledged', () => {
  const { tracker, changes } = setup();

  tracker.streamStarted();
  tracker.streamSettled(reply);
  tracker.streamStarted();
  tracker.streamSettled(reply);
  tracker.acknowledge();

  assert.deepEqual(changes, [
    { kind: 'working', unread: 0 },
    { kind: 'attention', unread: 1 },
    { kind: 'working', unread: 1 },
    { kind: 'attention', unread: 2 },
    { kind: 'idle', unread: 0 },
  ]);
});

test('counts an error nobody saw as unread too', () => {
  const { tracker } = setup();

  tracker.streamStarted();
  tracker.streamSettled(failed);

  assert.deepEqual(tracker.get(), { kind: 'attention', unread: 1 });
});

test('a stream that ended without a reply still settles and counts as unread', () => {
  const { tracker } = setup();

  tracker.streamStarted();
  tracker.streamSettled(undefined);

  assert.deepEqual(tracker.get(), { kind: 'attention', unread: 1 });
});

test.each([[offlineFailure], [timeoutFailure]])('an unreachable backend turns the dot offline once the errors were seen', (failure) => {
  const { tracker } = setup();

  tracker.healthChecked(failure);
  assert.deepEqual(tracker.get(), { kind: 'offline', unread: 0 });

  tracker.healthChecked(healthy);
  assert.deepEqual(tracker.get(), { kind: 'idle', unread: 0 });
});

test('an unread offline error shows attention first and offline after it is acknowledged', () => {
  const { tracker } = setup();

  tracker.streamStarted();
  tracker.streamSettled(offlineFailure);
  assert.equal(tracker.get().kind, 'attention');
  tracker.acknowledge();

  assert.deepEqual(tracker.get(), { kind: 'offline', unread: 0 });
});

test('a reply from the backend proves it is reachable again', () => {
  const { tracker, options } = setup();
  options.attended = true;

  tracker.healthChecked(offlineFailure);
  tracker.streamStarted();
  tracker.streamSettled(reply);

  assert.equal(tracker.get().kind, 'idle');
});

test('a reachable backend that errors does not count as offline', () => {
  const { tracker, options } = setup();
  options.attended = true;

  tracker.healthChecked(offlineFailure);
  tracker.streamStarted();
  tracker.streamSettled(failed);

  assert.equal(tracker.get().kind, 'idle');
});

test('a stream that ended without a reply leaves the offline reading alone', () => {
  const { tracker, options } = setup();
  options.attended = true;

  tracker.healthChecked(offlineFailure);
  tracker.streamStarted();
  tracker.streamSettled(undefined);

  assert.equal(tracker.get().kind, 'offline');
});

test('does not announce a change that leaves the state as it was', () => {
  const { tracker, changes } = setup();

  tracker.acknowledge();
  tracker.healthChecked(healthy);

  assert.deepEqual(changes, []);
});
