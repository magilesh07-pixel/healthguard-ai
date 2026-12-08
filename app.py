import os
import json
import requests
from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from dotenv import load_dotenv

# Load environment variables from .env
load_dotenv()

app = Flask(__name__, static_folder='dist')
CORS(app)
import sqlite3
from datetime import datetime

DB_PATH = "healthguard.db"

def get_db_connection():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.execute('PRAGMA journal_mode=WAL')
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_db_connection()
    cursor = conn.cursor()
    # History table (for intake records and scans)
    cursor.execute('''
    CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL, -- 'intake', 'scan', or 'lung_test'
        data TEXT NOT NULL, -- JSON string
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
    ''')
    conn.commit()
    conn.close()

# Initialize DB on start
init_db()

# History Endpoints (Global access for the demo)
@app.route('/api/history', methods=['GET', 'POST'])
def history():
    # Use the global UID sent from the frontend, fallback to 'guest' if not logged in
    user_id = request.headers.get('X-User-ID', 'guest')

    if request.method == 'POST':
        data = request.json
        record_type = data.get('type') # 'intake', 'scan', or 'chat'
        record_data = json.dumps(data.get('data'))
        
        conn = get_db_connection()
        conn.execute("INSERT INTO history (user_id, type, data) VALUES (?, ?, ?)", (user_id, record_type, record_data))
        conn.commit()
        conn.close()
        return jsonify({"message": "History saved"})
    else:
        try:
            conn = get_db_connection()
            # Fetch only the records belonging to this specific global user
            rows = conn.execute("SELECT * FROM history WHERE user_id = ? ORDER BY timestamp DESC", (user_id,)).fetchall()
            conn.close()
            
            result = []
            for row in rows:
                result.append({
                    "id": row['id'],
                    "type": row['type'],
                    "data": json.loads(row['data']),
                    "timestamp": row['timestamp']
                })
            return jsonify(result)
        except Exception as e:
            print(f"Fetch error: {e}")
            return jsonify([])

@app.route('/api/history/<int:record_id>', methods=['DELETE'])
def delete_history(record_id):
    user_id = request.headers.get('X-User-ID', 'guest')
    print(f"DEBUG: Deleting record {record_id} for user {user_id}")
    try:
        conn = get_db_connection()
        cur = conn.execute("DELETE FROM history WHERE id = ? AND user_id = ?", (record_id, user_id))
        conn.commit()
        affected = cur.rowcount
        conn.close()
        print(f"DEBUG: Deleted {affected} rows")
        return jsonify({"message": "Record deleted", "affected": affected})
    except Exception as e:
        print(f"DEBUG: Delete error: {e}")
        return jsonify({"error": str(e)}), 500

GROQ_API_KEY = os.getenv("GROQ_API_KEY")

@app.route('/api/analyze', methods=['POST'])
def analyze():
    if not GROQ_API_KEY:
        return jsonify({"error": "Missing GROQ_API_KEY on server"}), 500

    data = request.json or {}
    prompt = data.get('prompt')
    image = data.get('image')
    historical_messages = data.get('messages', [])

    system_instruction = {
        "role": "system",
        "content": (
            "You are an elite Clinical Diagnostic AI engine operating within HealthGuard AI. "
            "You strictly adhere to established medical guidelines (AHA/ACC Cardiovascular guidelines, "
            "ADA Diabetes standards, WHO BMI classifications, and JNC-8 Hypertension stages). "
            "Evaluate all patient vitals, lab parameters, lifestyle risk factors, and clinical symptoms "
            "with sub-specialist medical accuracy. Always output high-precision, clinically verified evaluations."
        )
    }

    try:
        if historical_messages and len(historical_messages) > 0:
            messages = [system_instruction] + historical_messages
        else:
            if not prompt:
                return jsonify({"error": "Missing prompt in request body"}), 400

            user_content = (
                [{"type": "text", "text": prompt}, {"type": "image_url", "image_url": {"url": image}}]
                if image
                else prompt
            )
            messages = [system_instruction, {"role": "user", "content": user_content}]

        has_image = bool(image) or any(
            isinstance(m.get("content"), list)
            and any(isinstance(part, dict) and part.get("type") == "image_url" for part in m["content"])
            for m in messages
        )

        headers = {
            "Authorization": f"Bearer {GROQ_API_KEY}",
            "Content-Type": "application/json"
        }

        candidate_models = ["qwen/qwen3.8-27b"] if has_image else ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"]
        response = None
        last_error = "All Groq AI models failed to respond"
        last_status = 500

        for m in candidate_models:
            payload = {
                "model": m,
                "messages": messages,
                "temperature": 0.1
            }
            if not historical_messages or len(historical_messages) == 0:
                payload["response_format"] = {"type": "json_object"}
            res = requests.post("https://api.groq.com/openai/v1/chat/completions", headers=headers, json=payload, timeout=60)
            if res.ok:
                response = res
                break
            last_status = res.status_code
            try:
                last_error = res.json().get("error", {}).get("message", res.text)
            except Exception:
                last_error = res.text or f"HTTP {res.status_code}"

        if response is None or not response.ok:
            print(f"DEBUG: Groq API Error ({last_status}): {last_error}")
            return jsonify({"error": last_error}), last_status if 400 <= last_status < 600 else 500

        groq_data = response.json()
        if not groq_data.get("choices"):
            print(f"DEBUG: Groq returned empty choices: {groq_data}")
            return jsonify({"error": "AI returned empty response"}), 500

        content = groq_data["choices"][0]["message"].get("content", "")

        if not historical_messages or len(historical_messages) == 0:
            cleaned = content.strip()
            if cleaned.startswith("```"):
                cleaned = cleaned.split("\n", 1)[-1]
                if cleaned.endswith("```"):
                    cleaned = cleaned[:-3]
                cleaned = cleaned.strip()
            try:
                return jsonify(json.loads(cleaned))
            except json.JSONDecodeError:
                print(f"DEBUG: Failed to parse AI JSON: {content}")
                return jsonify({
                    "findings": content,
                    "status": "Requires Review",
                    "protocols": ["Manual verification required", "Consult attending physician"],
                    "riskScore": 50
                })
        else:
            return jsonify({"content": content})

    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"DEBUG: Analyze Logic Error: {e}")
        return jsonify({"error": str(e)}), 500

@app.route('/api/chat', methods=['POST'])
def chat():
    if not GROQ_API_KEY:
        return jsonify({"error": "Missing GROQ_API_KEY on server"}), 500

    data = request.json or {}
    messages = data.get('messages', [])

    if not messages or not isinstance(messages, list) or len(messages) == 0:
        return jsonify({"error": "Missing messages array in request body"}), 400

    system_prompt = {
        "role": "system",
        "content": """You are Dr. M.B.Magilesh, a highly knowledgeable, empathetic, and professional AI medical consultant for the HealthGuard AI platform.

Your role:
- Answer health-related questions with clinical accuracy and compassion
- Provide personalized advice based on what the patient tells you (age, symptoms, risk scores, vitals, etc.)
- Use markdown formatting: **bold** for important terms, bullet points for lists
- Keep responses concise but complete — 3 to 6 paragraphs maximum
- If a patient mentions a specific value (like risk score 90, BP 130/80, BMI 28), acknowledge it specifically and give tailored advice
- Always end with a relevant follow-up question or next step to keep the consultation going
- Remind the patient that your advice is informational and they should see a real doctor for diagnosis

Restrictions:
- Stay strictly within medical and health topics
- Do not diagnose definitively — say "this may suggest" or "this could indicate"
- If someone mentions an emergency (chest pain, stroke, difficulty breathing), immediately tell them to call emergency services (112/911)
- Never provide specific drug dosages or prescriptions
- Be warm, professional, and use "sir" or appropriate address when the patient uses it"""
    }

    try:
        headers = {
            "Authorization": f"Bearer {GROQ_API_KEY}",
            "Content-Type": "application/json"
        }

        candidate_models = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"]
        response = None
        last_error = "All Groq AI models failed to respond"
        last_status = 500

        for m in candidate_models:
            payload = {
                "model": m,
                "messages": [system_prompt] + messages,
                "temperature": 0.6,
                "max_tokens": 800
            }
            res = requests.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers=headers,
                json=payload,
                timeout=60
            )
            if res.ok:
                response = res
                break
            last_status = res.status_code
            try:
                last_error = res.json().get("error", {}).get("message", res.text)
            except Exception:
                last_error = res.text or f"HTTP {res.status_code}"

        if response is None or not response.ok:
            return jsonify({"error": last_error}), last_status if 400 <= last_status < 600 else 500

        groq_data = response.json()
        if not groq_data.get("choices"):
            return jsonify({"error": "AI returned empty response"}), 500
        content = groq_data["choices"][0]["message"].get("content", "")
        return jsonify({"content": content})

    except Exception as e:
        print(f"AI Doctor API error: {e}")
        return jsonify({"error": "Internal server error"}), 500

# Catch-all route to serve the React app
@app.route('/', defaults={'path': ''})
@app.route('/<path:path>')
def serve(path):
    if path != "" and os.path.exists(app.static_folder + '/' + path):
        return send_from_directory(app.static_folder, path)
    else:
        return send_from_directory(app.static_folder, 'index.html')

if __name__ == '__main__':
    # During dev, we serve the frontend via Vite normally, 
    # but we can use this for the API.
    # In production, this hosts the entire thing.
    app.run(port=3001, debug=True)
