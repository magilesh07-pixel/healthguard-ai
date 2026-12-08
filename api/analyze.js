module.exports.default = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.GROQ_API_KEY) {
    return res.status(500).json({ error: 'Missing GROQ_API_KEY on server' });
  }

  const { prompt, image, messages: historicalMessages } = req.body || {};

  try {
    let messages = [];

    const systemInstruction = {
      role: 'system',
      content: `You are an elite Clinical Diagnostic AI engine operating within HealthGuard AI. 
You strictly adhere to established medical guidelines (AHA/ACC Cardiovascular guidelines, ADA Diabetes standards, WHO BMI classifications, and JNC-8 Hypertension stages).
Evaluate all patient vitals, lab parameters, lifestyle risk factors, and clinical symptoms with sub-specialist medical accuracy.
Always output high-precision, clinically verified evaluations.`
    };

    if (historicalMessages && historicalMessages.length > 0) {
      messages = [systemInstruction, ...historicalMessages];
    } else {
      if (!prompt) {
        return res.status(400).json({ error: 'Missing prompt in request body' });
      }

      const userContent = image
        ? [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: image } },
          ]
        : prompt;

      messages = [
        systemInstruction,
        {
          role: 'user',
          content: userContent,
        },
      ];
    }

    const hasImage = Boolean(image) || messages.some(
      (m) => Array.isArray(m.content) && m.content.some((part) => part?.type === 'image_url')
    );

    // Route vision payloads to multimodal model; text payloads to 120B with fallbacks
    const candidateModels = hasImage
      ? ['qwen/qwen3.8-27b']
      : ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];

    let groqResponse = null;
    let lastError = null;
    let lastStatus = 500;

    for (const model of candidateModels) {
      try {
        const bodyPayload = {
          model,
          messages,
          temperature: 0.1,
        };

        // Add response_format json_object for initial diagnostic calls
        if (!historicalMessages || historicalMessages.length === 0) {
          bodyPayload.response_format = { type: 'json_object' };
        }

        const resCandidate = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
        });

        if (resCandidate.ok) {
          groqResponse = resCandidate;
          break;
        } else {
          lastStatus = resCandidate.status;
          const errData = await resCandidate.json().catch(() => ({}));
          lastError = errData.error?.message || `HTTP ${resCandidate.status}`;
        }
      } catch (e) {
        lastError = e.message;
      }
    }

    if (!groqResponse) {
      return res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 500).json({
        error: lastError || 'All Groq AI models failed to respond'
      });
    }

    const data = await groqResponse.json();
    const content = data.choices?.[0]?.message?.content || '';

    // Return parsed JSON for diagnostic, or raw text for chat
    if (!historicalMessages || historicalMessages.length === 0) {
      try {
        // Strip markdown code block wrappers if present
        const cleanedContent = content.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
        return res.status(200).json(JSON.parse(cleanedContent));
      } catch (e) {
        return res.status(200).json({
          findings: content,
          status: 'Requires Review',
          protocols: ['Manual verification required', 'Consult attending physician'],
          riskScore: 50
        });
      }
    } else {
      return res.status(200).json({ content });
    }

  } catch (error) {
    console.error('Proxy error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
