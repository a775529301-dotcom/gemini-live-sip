'use strict';

const http = require('http');
const { SipClient } = require('./sip-client');
const { GeminiLiveSession } = require('./gemini-live');

const PORT = Number(process.env.PORT || 3000);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_LIVE_MODEL = process.env.GEMINI_LIVE_MODEL || 'gemini-live-1';
const GEMINI_VOICE = process.env.GEMINI_VOICE || 'Puck';
const CF_WORKER_URL = process.env.CF_WORKER_URL || '';
const CF_WORKER_TOKEN = process.env.CF_WORKER_TOKEN || '';
const SYSTEM_INSTRUCTION =
  process.env.SYSTEM_INSTRUCTION ||
  'אתה עוזר קולי ידידותי, ברור ותמציתי בעברית בטלפון. ענה במשפטים קצרים וטבעיים שמתאימים להאזנה בשיחה.';

const SIP_SERVER = process.env.SIP_SERVER || 'sip.yemot.co.il';
const SIP_PORT = Number(process.env.SIP_PORT || 5060);
const SIP_USERNAME = process.env.SIP_USERNAME || '';
const SIP_PASSWORD = process.env.SIP_PASSWORD || '';
const SIP_LOCAL_PORT = Number(process.env.SIP_LOCAL_PORT || 0);
const SIP_EXPIRES = Number(process.env.SIP_EXPIRES || 120);

let sipClient = null;
const missing = [];
if (!GEMINI_API_KEY) missing.push('GEMINI_API_KEY');
if (!SIP_USERNAME) missing.push('SIP_USERNAME');
if (!SIP_PASSWORD) missing.push('SIP_PASSWORD');

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200);
    res.end(
      JSON.stringify({
        service: 'gemini-live-sip',
        status: missing.length ? 'waiting_for_config' : 'running',
        missingEnv: missing,
        model: GEMINI_LIVE_MODEL,
        cfWorkerConfigured: Boolean(CF_WORKER_URL),
        sip: sipClient ? sipClient.getStatus() : null
      })
    );
    return;
  }
  res.writeHead(404);
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`[server] gemini-live-sip listening on :${PORT}`);
  if (missing.length) {
    console.warn(`[server] missing env vars: ${missing.join(', ')} (SIP registration paused)`);
    return;
  }

  sipClient = new SipClient({
    server: SIP_SERVER,
    port: SIP_PORT,
    username: SIP_USERNAME,
    password: SIP_PASSWORD,
    localPort: SIP_LOCAL_PORT,
    expires: SIP_EXPIRES,
    createGeminiSession: callbacks =>
      new GeminiLiveSession({
        apiKey: GEMINI_API_KEY,
        model: GEMINI_LIVE_MODEL,
        voice: GEMINI_VOICE,
        systemInstruction: SYSTEM_INSTRUCTION,
        cfWorkerUrl: CF_WORKER_URL,
        cfWorkerToken: CF_WORKER_TOKEN,
        onAudio8k: callbacks.onAudio8k,
        onInterrupted: callbacks.onInterrupted,
        onClose: callbacks.onClose
      })
  });

  try {
    await sipClient.start();
  } catch (err) {
    console.error('[server] SIP start failed:', err.message);
  }
});

function shutdown() {
  if (sipClient) sipClient.stop();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
