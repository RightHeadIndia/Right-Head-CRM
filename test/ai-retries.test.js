const test = require('node:test');
const assert = require('node:assert/strict');
const { extractRecruitIQJob } = require('../lib/ai');

test('RecruitIQ retries temporary Gemini overloads before returning extracted requirements', async t => {
  const original = Object.fromEntries(['GEMINI_API_KEY', 'AI_PROVIDER', 'AI_BASE_URL'].map(name => [name, process.env[name]]));
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.AI_PROVIDER = 'gemini';
  delete process.env.AI_BASE_URL;
  t.after(() => {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  let calls = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    calls++;
    if (calls < 3) return new Response(JSON.stringify({ error: { message: 'temporary overload' } }), { status: 503 });
    const result = {
      title: 'Talent Acquisition Specialist', minExperience: '4 years', education: [], skills: ['Full-cycle recruitment'],
      preferredSkills: [], industries: [], responsibilities: [], tools: [], certifications: [], mandatory: []
    };
    assert.match(String(url), /models\/gemini-3\.8-flash:generateContent$/);
    const request = JSON.parse(options.body);
    assert.equal(request.generationConfig.responseMimeType, 'application/json');
    assert.ok(request.generationConfig.responseJsonSchema);
    return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(result) }] } }] }), { status: 200 });
  });

  const context = { load: () => ({ settings: { ai: { provider: 'gemini' } } }) };
  const result = await extractRecruitIQJob(context, 'Talent Acquisition Specialist with four years of full-cycle recruitment experience.');
  assert.equal(calls, 3);
  assert.equal(result.title, 'Talent Acquisition Specialist');
  assert.deepEqual(result.requirements.skills, ['Full-cycle recruitment']);
});
