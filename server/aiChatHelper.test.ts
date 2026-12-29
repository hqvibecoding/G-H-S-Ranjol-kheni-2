import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AttemptCooldownTracker,
  buildModelAttempts,
  buildVerifiedSchoolFallback,
  classifyQueryBudget,
  collectCandidateGeminiKeys,
  isQuotaOrRateLimitError,
  sanitizeMessages,
  shouldUseWebSearch,
} from './aiChatHelper.ts';

test('shouldUseWebSearch skips web search for greetings and local school stats', () => {
  assert.equal(shouldUseWebSearch('Hi'), false);
  assert.equal(shouldUseWebSearch('How many students are in our school?'), false);
  assert.equal(shouldUseWebSearch('Total Students & Classes?'), false);
  assert.equal(shouldUseWebSearch('Why choose GHS Ranjolkheni?'), false);
});

test('shouldUseWebSearch enables web search for current notifications and external queries', () => {
  assert.equal(shouldUseWebSearch('Latest KSEAB SSLC exam timetable 2027 notification'), true);
  assert.equal(shouldUseWebSearch('Today Karnataka school holiday news'), true);
  assert.equal(shouldUseWebSearch('Karnataka government student scholarship updates'), true);
});

test('classifyQueryBudget detects short, normal, detailed, and long requests', () => {
  assert.equal(classifyQueryBudget('How many boys in Class 10?'), 'short');
  assert.equal(classifyQueryBudget('Short answer: how many teachers?'), 'short');
  assert.equal(classifyQueryBudget('Explain in detail why parents should choose GHS Ranjolkheni'), 'detailed');
  assert.equal(classifyQueryBudget('Give a comprehensive full detail guide about the school'), 'long');
  assert.equal(classifyQueryBudget('What facilities are available at the school campus?'), 'normal');
});

test('collectCandidateGeminiKeys deduplicates env and backup keys while skipping placeholders', () => {
  const keys = collectCandidateGeminiKeys(
    {
      GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
      GEMINI_API_KEYS: 'key1, key2, key1',
    },
    ['key2', 'key3']
  );
  assert.deepEqual(keys, ['key1', 'key2', 'key3']);
});

test('isQuotaOrRateLimitError detects 429 and RESOURCE_EXHAUSTED errors', () => {
  assert.equal(isQuotaOrRateLimitError(new Error('429 You exceeded your current quota')), true);
  assert.equal(isQuotaOrRateLimitError(new Error('RESOURCE_EXHAUSTED')), true);
  assert.equal(isQuotaOrRateLimitError(new Error('Network timeout')), false);
});

test('sanitizeMessages enforces 4000 char cap and strips invalid turns', () => {
  const longText = 'a'.repeat(5000);
  const res = sanitizeMessages([
    { role: 'system', content: 'ignored' },
    { role: 'user', content: longText },
    { role: 'assistant', content: '   ' },
  ]);
  assert.equal(res.length, 1);
  assert.equal(res[0].content.length, 4000);
});

test('buildVerifiedSchoolFallback answers enrollment and faculty questions from portal data', () => {
  const enrollment = buildVerifiedSchoolFallback('How many students?', null, true);
  assert.match(enrollment, /110/);
  assert.match(enrollment, /Class 10/);

  const facultyReply = buildVerifiedSchoolFallback(
    'Teacher List & Subjects?',
    {
      collegeInfo: null,
      faculty: [{ fullName: 'Manjunatha N R', subject: 'Science', teachingLevel: 'High School' }],
      academicResults: [],
      events: [],
      eventCategories: [],
      sports: [],
      videos: [],
      students: [],
      timeline: [],
      isCloudInitialized: true,
      fetchedAt: '',
    },
    true
  );
  assert.match(facultyReply, /Manjunatha N R/);
  assert.match(facultyReply, /Science/);
});

test('AttemptCooldownTracker skips cooling down key/model combinations and prioritizes flash-lite', () => {
  const tracker = new AttemptCooldownTracker();
  const now = 1_000_000;
  tracker.markFailure({ apiKey: 'k1', model: 'gemini-3.5-flash-lite', withSearch: false }, new Error('429'), now);

  const attempts = buildModelAttempts(['k1', 'k2'], false, tracker, now + 1000);
  assert.equal(attempts[0].apiKey, 'k2');
  assert.equal(attempts[0].model, 'gemini-3.5-flash-lite');
  assert.equal(attempts[0].withSearch, false);

  // After 5 min cooldown expires, k1 is eligible again
  const afterCooldown = buildModelAttempts(['k1', 'k2'], false, tracker, now + 5 * 60_000 + 1);
  assert.equal(afterCooldown[0].apiKey, 'k1');

  // Faster recorded key is automatically prioritized first
  tracker.recordSuccess({ apiKey: 'k1', model: 'gemini-3.5-flash-lite', withSearch: false }, 3500);
  tracker.recordSuccess({ apiKey: 'k2', model: 'gemini-3.5-flash-lite', withSearch: false }, 650);
  const fastestFirst = buildModelAttempts(['k1', 'k2'], false, tracker, now + 6 * 60_000);
  assert.equal(fastestFirst[0].apiKey, 'k2');
});

