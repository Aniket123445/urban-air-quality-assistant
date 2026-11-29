import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuestion, MAX_QUESTION_LENGTH } from '../src/intent.js';

test('parses activity, time, duration and condition from one question', () => {
  assert.deepEqual(parseQuestion('Can I go for a 45 minute run at 6pm? I have asthma.'), {
    activity: 'run', hour: 18, durationMinutes: 45, conditions: ['respiratory'],
  });
});

test('understands 24h clock times and hours', () => {
  const r = parseQuestion('cycling to the office at 08:30 for 1.5 hours');
  assert.equal(r.activity, 'cycle');
  assert.equal(r.hour, 8);
  assert.equal(r.durationMinutes, 90);
});

test('handles 12am/12pm edge cases', () => {
  assert.equal(parseQuestion('walk at 12am').hour, 0);
  assert.equal(parseQuestion('walk at 12 pm').hour, 12);
});

test('bare "at N" assumes daytime and ignores durations', () => {
  assert.equal(parseQuestion('walk at 5').hour, 17);
  assert.equal(parseQuestion('walk at 9').hour, 9);
  assert.equal(parseQuestion('walk at 2 hours').hour, null);
});

test('maps parts of the day and "now"', () => {
  assert.equal(parseQuestion('morning jog').hour, 7);
  assert.equal(parseQuestion('evening walk with the dog').hour, 18);
  assert.equal(parseQuestion('is it safe to run right now').hour, null);
});

test('recognises more activities', () => {
  assert.equal(parseQuestion('can my kids play in the park').activity, 'kids_play');
  assert.equal(parseQuestion('cricket match this afternoon').activity, 'sports');
  assert.equal(parseQuestion('should I open the windows').activity, 'home');
  assert.equal(parseQuestion('quick trip to the grocery store').activity, 'errands');
  assert.equal(parseQuestion('yoga session').activity, 'indoor_workout');
});

test('detects multiple conditions', () => {
  assert.deepEqual(parseQuestion('I am pregnant and have a heart condition').conditions, ['cardiac', 'pregnancy']);
});

test('durations: "an hour", "half an hour", "2 hrs"', () => {
  assert.equal(parseQuestion('walk for an hour').durationMinutes, 60);
  assert.equal(parseQuestion('walk for half an hour').durationMinutes, 30);
  assert.equal(parseQuestion('ride for 2 hrs').durationMinutes, 120);
});

test('empty, non-string and oversized input are handled safely', () => {
  const empty = { activity: null, hour: null, durationMinutes: null, conditions: [] };
  assert.deepEqual(parseQuestion(''), empty);
  assert.deepEqual(parseQuestion(null), empty);
  assert.deepEqual(parseQuestion(42), empty);
  const long = `${'x '.repeat(MAX_QUESTION_LENGTH)} run`;
  assert.equal(parseQuestion(long).activity, null); // text beyond the limit is ignored
});
