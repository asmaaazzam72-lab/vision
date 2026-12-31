const DEFAULT_MODELS = {
  gemini: 'google/gemini-2.0-flash-001',
  claude: 'anthropic/claude-3.5-sonnet',
  chatgpt: 'openai/gpt-4o-mini',
  deepseek: 'deepseek/deepseek-chat'
};

async function callOpenRouter(apiKey, modelId, messages) {
  const t0 = Date.now();
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'X-Title': 'VISION'
      },
      body: JSON.stringify({ model: modelId, messages, temperature: 0.2 })
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { ok: false, text: `HTTP ${res.status} ${errText.slice(0, 100)}`, ms: Date.now() - t0 };
    }
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    if (!text) return { ok: false, text: 'رد فارغ', ms: Date.now() - t0 };
    return { ok: true, text, ms: Date.now() - t0 };
  } catch (err) {
    return { ok: false, text: err.message, ms: Date.now() - t0 };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'OPENROUTER_API_KEY is not configured on the server.' });
  }

  const { prompt, mode = 'deep', mathHint = '', judge = 'claude', peerReview = true } = req.body || {};
  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'Missing prompt' });
  }

  const keys = mode === 'fast' ? ['gemini', 'deepseek'] : ['gemini', 'claude', 'chatgpt', 'deepseek'];
  const sysMsg = 'أجب بدقة واختصار وبنفس لغة السؤال. إن لم تكن متأكداً من معلومة فاذكر ذلك صراحة ولا تخمّن.';
  const userContent = prompt + (mathHint ? `\n(${mathHint})` : '');

  const drafts = {};
  const results = await Promise.all(keys.map(async key => {
    const r = await callOpenRouter(apiKey, DEFAULT_MODELS[key], [
      { role: 'system', content: sysMsg },
      { role: 'user', content: userContent }
    ]);
    drafts[key] = r;
    return { key, ...r };
  }));

  const successful = results.filter(r => r.ok);
  if (successful.length === 0) {
    return res.status(502).json({ error: 'فشل الاتصال بجميع النماذج', drafts });
  }

  const anonBlock = successful.map((r, i) => `إجابة ${i + 1}:\n${r.text}`).join('\n\n');
  const reviews = {};

  if (mode !== 'fast' && peerReview && successful.length >= 2) {
    await Promise.all(successful.map(async r => {
      const rev = await callOpenRouter(apiKey, DEFAULT_MODELS[r.key], [
        { role: 'system', content: 'راجع الإجابات التالية ضد السؤال. اذكر بإيجاز أي خطأ أو تعارض أو اكتب "سليمة".' },
        { role: 'user', content: `السؤال: ${userContent}\n\n${anonBlock}` }
      ]);
      reviews[r.key] = rev.ok ? rev.text : 'تعذرت المراجعة';
    }));
  }

  const judgeKey = successful.some(s => s.key === judge) ? judge : successful[0].key;
  const reviewBlock = Object.keys(reviews).length
    ? '\n\nملاحظات التدقيق:\n' + Object.values(reviews).map(t => `- ${t}`).join('\n')
    : '';

  const judgeRes = await callOpenRouter(apiKey, DEFAULT_MODELS[judgeKey], [
    { role: 'system', content: 'ادمج أدق ما في الإجابات وملاحظات التدقيق في رد واحد نهائي دقيق ومباشر بنفس لغة المستخدم. إن وُجد خلاف حقيقي نبّه عليه بصراحة.' },
    { role: 'user', content: `السؤال: ${userContent}\n\n${anonBlock}${reviewBlock}` }
  ]);

  return res.status(200).json({
    final: judgeRes.ok ? judgeRes.text : successful[0].text,
    consensus: `${successful.length}/${keys.length} توافق`,
    drafts,
    reviews
  });
}
