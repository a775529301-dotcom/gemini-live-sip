'use strict';

const WebSocket = require('ws');
const { bufferLEToInt16, resample24kTo8k } = require('./codec');

const WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

class GeminiLiveSession {
  constructor(opts) {
    this.apiKey = opts.apiKey;
    this.model = opts.model || 'gemini-live-1';
    this.voice = opts.voice || 'Puck';
    this.systemInstruction = opts.systemInstruction;
    this.cfWorkerUrl = opts.cfWorkerUrl || '';
    this.cfWorkerToken = opts.cfWorkerToken || '';
    this.onAudio8k = opts.onAudio8k || (() => {});
    this.onInterrupted = opts.onInterrupted || (() => {});
    this.onClose = opts.onClose || (() => {});
    this.onLog = opts.onLog || console.log;
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.keepAliveTimer = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const url = `${WS_BASE}?key=${encodeURIComponent(this.apiKey)}`;
      this.ws = new WebSocket(url);

      const onOpen = () => {
        const modelName = this.model.startsWith('models/') ? this.model : `models/${this.model}`;
        const setup = {
          setup: {
            model: modelName,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: this.voice }
                }
              }
            },
            systemInstruction: {
              parts: [{ text: this.systemInstruction }]
            }
          }
        };

        if (this.cfWorkerUrl) {
          setup.setup.tools = [
            {
              functionDeclarations: [
                {
                  name: 'call_worker_action',
                  description: 'Call the Cloudflare Worker backend for web lookups, actions, or external data.',
                  parameters: {
                    type: 'OBJECT',
                    properties: {
                      action: { type: 'STRING', description: 'Action name' },
                      query: { type: 'STRING', description: 'Payload or search text' }
                    },
                    required: ['action']
                  }
                }
              ]
            }
          ];
        }

        this.ws.send(JSON.stringify(setup));
        this.keepAliveTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            // Send silent PCM frame if idle so the 120s timeout does not drop the call
            const silence = Buffer.alloc(640);
            this.sendAudio16k(silence);
          }
        }, 25000);
        if (this.keepAliveTimer.unref) this.keepAliveTimer.unref();
        resolve();
      };

      this.ws.once('open', onOpen);
      this.ws.once('error', err => {
        if (!this.ready) reject(err);
        this.onLog('[gemini-live] ws error:', err.message);
      });

      this.ws.on('message', raw => {
        this._handleMessage(raw).catch(err => {
          this.onLog('[gemini-live] message error:', err.message);
        });
      });

      this.ws.on('close', (code, reason) => {
        this.ready = false;
        this.closed = true;
        if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
        this.onLog(`[gemini-live] closed (${code}) ${reason ? reason.toString() : ''}`);
        this.onClose(code, reason);
      });
    });
  }

  async _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.setupComplete) {
      this.ready = true;
      this.onLog('[gemini-live] session ready');
      return;
    }

    if (msg.serverContent) {
      if (msg.serverContent.interrupted) {
        this.onInterrupted();
        return;
      }
      const parts = msg.serverContent.modelTurn?.parts || [];
      for (const part of parts) {
        const inline = part.inlineData;
        if (inline && inline.data && String(inline.mimeType || '').startsWith('audio/pcm')) {
          const pcm24Buf = Buffer.from(inline.data, 'base64');
          const pcm24 = bufferLEToInt16(pcm24Buf);
          const pcm8 = resample24kTo8k(pcm24);
          this.onAudio8k(pcm8);
        }
      }
    }

    if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
      const responses = [];
      for (const fc of msg.toolCall.functionCalls) {
        let output = { error: 'CF_WORKER_URL not configured' };
        if (this.cfWorkerUrl) {
          try {
            const headers = { 'Content-Type': 'application/json' };
            if (this.cfWorkerToken) headers['Authorization'] = `Bearer ${this.cfWorkerToken}`;
            const res = await fetch(this.cfWorkerUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify({ tool: fc.name, args: fc.args || {} })
            });
            output = await res.json().catch(() => ({ status: res.status }));
          } catch (err) {
            output = { error: err.message };
          }
        }
        responses.push({
          id: fc.id,
          name: fc.name,
          response: { result: output }
        });
      }
      this._send({ toolResponse: { functionResponses: responses } });
    }
  }

  sendAudio16k(pcm16Buf) {
    if (!this.ready || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this._send({
      realtimeInput: {
        audio: {
          data: pcm16Buf.toString('base64'),
          mimeType: 'audio/pcm;rate=16000'
        }
      }
    });
  }

  sendText(text) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this._send({ realtimeInput: { text } });
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }
}

module.exports = { GeminiLiveSession };
