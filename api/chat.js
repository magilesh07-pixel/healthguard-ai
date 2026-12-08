module.exports.default = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: 'Missing GROQ_API_KEY on server' });
  }

  const { messages } = req.body || {};

  if (!messages || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'Missing messages array in request body' });
  }

  const systemPrompt = {
    role: 'system',
    content: `You are Dr. M.B.Magilesh, an elite AI Physician and Chief Medical Information Officer for HealthGuard AI.

Your Clinical Guidelines:
- Provide evidence-based, clinically precise medical consultations with warm, professional bedside manner.
- Carefully evaluate patient vitals, reported symptoms, lab history, and risk scores.
- Structure your response using markdown (**bolding**, bullet points, clear medical headings).
- Explain medical terms clearly (e.g. explain hypertension, glycemic variability, lipid panels).
- Give actionable, evidence-based recommendations (dietary, lifestyle, monitoring, specialty referral).
- If emergency symptoms are present (crushing chest pain, severe shortness of breath, sudden numbness/weakness, loss of consciousness), immediately advise calling emergency services (112/911).
- Always include an empathetic, actionable closing question to guide the consultation.`
  };

  const candidateModels = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];
  let groqResponse = null;
  let lastError = null;

  for (const model of candidateModels) {
    try {
      const resCandidate = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: model,
          messages: [systemPrompt, ...messages],
          temperature: 0.6,
          max_tokens: 800,
        }),
      });

      if (resCandidate.ok) {
        groqResponse = resCandidate;
        break;
      } else {
        const errData = await resCandidate.json().catch(() => ({}));
        lastError = errData.error?.message || `HTTP ${resCandidate.status}`;
      }
    } catch (e) {
      lastError = e.message;
    }
  }

  if (!groqResponse) {
    return res.status(500).json({ error: lastError || 'All Groq AI models failed to respond' });
  }

  const data = await groqResponse.json();
  const content = data.choices[0]?.message?.content || '';
  return res.status(200).json({ content });
}
