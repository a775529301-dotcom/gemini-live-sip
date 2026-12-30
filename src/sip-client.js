'use strict';

const dgram = require('dgram');
const crypto = require('crypto');
const dns = require('dns').promises;
const {
  decodeG711ToPcm16,
  encodePcm16ToG711,
  resample8kTo16k,
  int16ToBufferLE
} = require('./codec');

function md5(str) {
  return crypto.createHash('md5').update(str).digest('hex');
}

function randomHex(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

function parseSipMessage(raw) {
  const text = raw.toString('utf8');
  const sepIdx = text.indexOf('\r\n\r\n');
  const headerPart = sepIdx >= 0 ? text.slice(0, sepIdx) : text;
  const body = sepIdx >= 0 ? text.slice(sepIdx + 4) : '';
  const lines = headerPart.split('\r\n');
  const startLine = lines.shift() || '';
  const headers = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim();
      if (!headers[k]) headers[k] = [];
      headers[k].push(v);
    }
  }
  return { startLine, headers, body, isResponse: startLine.startsWith('SIP/2.0') };
}

function getHeader(msg, name) {
  return msg.headers[name.toLowerCase()]?.[0] || '';
}

function parseDigestChallenge(header) {
  const out = {};
  const m = header.match(/Digest\s+(.*)/i);
  if (!m) return out;
  const re = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^,\s]*))/g;
  let match;
  while ((match = re.exec(m[1])) !== null) {
    out[match[1].toLowerCase()] = match[2] !== undefined ? match[2] : match[3];
  }
  return out;
}

function buildAuthHeader({ username, password, method, uri, challenge }) {
  const realm = challenge.realm || '';
  const nonce = challenge.nonce || '';
  const qop = challenge.qop ? challenge.qop.split(',')[0].trim() : '';
  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  let response;
  let extra = '';
  if (qop === 'auth') {
    const nc = '00000001';
    const cnonce = randomHex(8);
    response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`);
    extra = `, qop=auth, nc=${nc}, cnonce="${cnonce}"`;
  } else {
    response = md5(`${ha1}:${nonce}:${ha2}`);
  }
  return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5${extra}`;
}

function parseSdpRemote(sdp) {
  let ip = '';
  let port = 0;
  let pt = 8;
  let codec = 'PCMA';
  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('c=IN IP4 ')) {
      ip = line.slice(9).trim();
    } else if (line.startsWith('m=audio ')) {
      const parts = line.split(/\s+/);
      port = parseInt(parts[1], 10) || 0;
      const pts = parts.slice(3).map(Number);
      if (pts.includes(8)) {
        pt = 8;
        codec = 'PCMA';
      } else if (pts.includes(0)) {
        pt = 0;
        codec = 'PCMU';
      }
    }
  }
  return { ip, port, pt, codec };
}

class SipClient {
  constructor(opts) {
    this.server = opts.server || 'sip.yemot.co.il';
    this.serverPort = Number(opts.port || 5060);
    this.username = opts.username;
    this.password = opts.password;
    this.expires = Number(opts.expires || 120);
    this.localPort = Number(opts.localPort || 0);
    this.createGeminiSession = opts.createGeminiSession;
    this.onLog = opts.onLog || console.log;

    this.socket = dgram.createSocket('udp4');
    this.serverIp = '';
    this.localIp = '0.0.0.0';
    this.regCallId = `${randomHex(12)}@gemini-live-sip`;
    this.regTag = randomHex(6);
    this.cseq = 1;
    this.registered = false;
    this.lastRegisterAt = null;
    this.lastRegisterError = null;
    this.regTimer = null;
    this.activeCalls = new Map();
  }

  getStatus() {
    return {
      server: `${this.server}:${this.serverPort}`,
      username: this.username ? `${this.username.slice(0, 3)}***` : '',
      registered: this.registered,
      lastRegisterAt: this.lastRegisterAt,
      lastRegisterError: this.lastRegisterError,
      activeCalls: this.activeCalls.size
    };
  }

  async start() {
    const looked = await dns.lookup(this.server, { family: 4 });
    this.serverIp = looked.address;

    await new Promise((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.bind(this.localPort, () => {
        this.localPort = this.socket.address().port;
        this.localIp = this._detectLocalIp();
        resolve();
      });
    });

    this.socket.on('message', (buf, rinfo) => {
      this._onMessage(buf, rinfo).catch(err => {
        this.onLog('[sip] handler error:', err.message);
      });
    });

    this.sendRegister();
    const intervalMs = Math.max(30, this.expires - 20) * 1000;
    this.regTimer = setInterval(() => this.sendRegister(), intervalMs);
    if (this.regTimer.unref) this.regTimer.unref();
    this.onLog(`[sip] listening UDP:${this.localPort}, registering to ${this.server} (${this.serverIp})`);
  }

  _detectLocalIp() {
    const os = require('os');
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) return net.address;
      }
    }
    return '127.0.0.1';
  }

  sendRegister(authHeader = '') {
    const uri = `sip:${this.server}`;
    const branch = `z9hG4bK${randomHex(8)}`;
    const cseq = this.cseq++;
    const lines = [
      `REGISTER ${uri} SIP/2.0`,
      `Via: SIP/2.0/UDP ${this.localIp}:${this.localPort};branch=${branch};rport`,
      `Max-Forwards: 70`,
      `From: <sip:${this.username}@${this.server}>;tag=${this.regTag}`,
      `To: <sip:${this.username}@${this.server}>`,
      `Call-ID: ${this.regCallId}`,
      `CSeq: ${cseq} REGISTER`,
      `Contact: <sip:${this.username}@${this.localIp}:${this.localPort}>`,
      `Expires: ${this.expires}`,
      `User-Agent: gemini-live-sip/1.0`,
      ...(authHeader ? [`Authorization: ${authHeader}`] : []),
      `Content-Length: 0`,
      '',
      ''
    ];
    this._sendRaw(lines.join('\r\n'));
  }

  _sendRaw(text, ip = this.serverIp, port = this.serverPort) {
    const buf = Buffer.from(text, 'utf8');
    this.socket.send(buf, port, ip);
  }

  async _onMessage(buf, rinfo) {
    const msg = parseSipMessage(buf);
    if (msg.isResponse) {
      const code = parseInt(msg.startLine.split(' ')[1], 10);
      const cseqHeader = getHeader(msg, 'cseq');
      if (cseqHeader.includes('REGISTER')) {
        if (code === 200) {
          this.registered = true;
          this.lastRegisterAt = new Date().toISOString();
          this.lastRegisterError = null;
          this.onLog('[sip] REGISTER 200 OK');
        } else if (code === 401 || code === 407) {
          const challHeader = getHeader(msg, code === 401 ? 'www-authenticate' : 'proxy-authenticate');
          const challenge = parseDigestChallenge(challHeader);
          const auth = buildAuthHeader({
            username: this.username,
            password: this.password,
            method: 'REGISTER',
            uri: `sip:${this.server}`,
            challenge
          });
          this.sendRegister(auth);
        } else {
          this.registered = false;
          this.lastRegisterError = msg.startLine;
          this.onLog('[sip] REGISTER error:', msg.startLine);
        }
      }
      return;
    }

    const method = msg.startLine.split(' ')[0];
    if (method === 'OPTIONS') {
      this._replySimple(msg, rinfo, '200 OK');
    } else if (method === 'INVITE') {
      await this._handleInvite(msg, rinfo);
    } else if (method === 'ACK') {
      // call established
    } else if (method === 'BYE' || method === 'CANCEL') {
      const callId = getHeader(msg, 'call-id');
      this._endCall(callId);
      this._replySimple(msg, rinfo, '200 OK');
    }
  }

  _replySimple(msg, rinfo, status) {
    const via = (msg.headers['via'] || []).map(v => `Via: ${v}`).join('\r\n');
    const lines = [
      `SIP/2.0 ${status}`,
      via,
      `From: ${getHeader(msg, 'from')}`,
      `To: ${getHeader(msg, 'to')}`,
      `Call-ID: ${getHeader(msg, 'call-id')}`,
      `CSeq: ${getHeader(msg, 'cseq')}`,
      `Content-Length: 0`,
      '',
      ''
    ];
    this._sendRaw(lines.join('\r\n'), rinfo.address, rinfo.port);
  }

  async _handleInvite(msg, rinfo) {
    const callId = getHeader(msg, 'call-id');
    if (this.activeCalls.has(callId)) return;

    this._replySimple(msg, rinfo, '180 Ringing');
    const remote = parseSdpRemote(msg.body);
    const rtpSock = dgram.createSocket('udp4');
    await new Promise((resolve, reject) => {
      rtpSock.once('error', reject);
      rtpSock.bind(0, resolve);
    });
    const localRtpPort = rtpSock.address().port;

    const call = {
      callId,
      rtpSock,
      remoteIp: remote.ip || rinfo.address,
      remotePort: remote.port,
      pt: remote.pt,
      codec: remote.codec,
      seq: Math.floor(Math.random() * 60000),
      ts: Math.floor(Math.random() * 100000),
      ssrc: crypto.randomBytes(4).readUInt32BE(0),
      outQueue: [],
      pacer: null,
      gemini: null
    };

    const gemini = this.createGeminiSession({
      callId,
      onAudio8k: pcm8 => {
        const g711 = encodePcm16ToG711(pcm8, call.codec);
        for (let off = 0; off < g711.length; off += 160) {
          call.outQueue.push(g711.subarray(off, Math.min(off + 160, g711.length)));
        }
      },
      onInterrupted: () => {
        call.outQueue.length = 0;
      },
      onClose: () => {
        this._endCall(callId);
      }
    });
    call.gemini = gemini;
    this.activeCalls.set(callId, call);

    try {
      await gemini.connect();
    } catch (err) {
      this.onLog('[sip] failed to connect Gemini Live:', err.message);
      this._endCall(callId);
      this._replySimple(msg, rinfo, '503 Service Unavailable');
      return;
    }

    // Receive RTP from Yemot -> decode G.711 -> upsample 8k->16k -> send to Gemini Live
    rtpSock.on('message', (pkt, pktInfo) => {
      // Symmetric RTP latch so return media follows NAT pinhole
      call.remoteIp = pktInfo.address;
      call.remotePort = pktInfo.port;
      if (pkt.length <= 12) return;
      const csrcCount = pkt[0] & 0x0f;
      const headerLen = 12 + csrcCount * 4;
      if (pkt.length <= headerLen) return;
      const payload = pkt.subarray(headerLen);
      const pcm8 = decodeG711ToPcm16(payload, call.codec);
      const pcm16 = resample8kTo16k(pcm8);
      gemini.sendAudio16k(int16ToBufferLE(pcm16));
    });

    // Pace outbound RTP packets every 20ms (160 samples @ 8kHz)
    call.pacer = setInterval(() => {
      if (!call.remotePort) return;
      const chunk = call.outQueue.shift();
      if (!chunk || chunk.length === 0) return;
      const header = Buffer.allocUnsafe(12);
      header[0] = 0x80;
      header[1] = call.pt & 0x7f;
      header.writeUInt16BE(call.seq & 0xffff, 2);
      header.writeUInt32BE(call.ts >>> 0, 4);
      header.writeUInt32BE(call.ssrc >>> 0, 8);
      call.seq = (call.seq + 1) & 0xffff;
      call.ts = (call.ts + chunk.length) >>> 0;
      rtpSock.send(Buffer.concat([header, chunk]), call.remotePort, call.remoteIp);
    }, 20);
    if (call.pacer.unref) call.pacer.unref();

    const toTag = randomHex(6);
    const toHeader = getHeader(msg, 'to');
    const toWithTag = toHeader.includes(';tag=') ? toHeader : `${toHeader};tag=${toTag}`;
    const sdp = [
      'v=0',
      `o=gemini-live 0 0 IN IP4 ${this.localIp}`,
      's=Gemini Live SIP',
      `c=IN IP4 ${this.localIp}`,
      't=0 0',
      `m=audio ${localRtpPort} RTP/AVP ${call.pt}`,
      `a=rtpmap:${call.pt} ${call.codec}/8000`,
      'a=ptime:20',
      'a=sendrecv',
      ''
    ].join('\r\n');

    const via = (msg.headers['via'] || []).map(v => `Via: ${v}`).join('\r\n');
    const okLines = [
      'SIP/2.0 200 OK',
      via,
      `From: ${getHeader(msg, 'from')}`,
      `To: ${toWithTag}`,
      `Call-ID: ${callId}`,
      `CSeq: ${getHeader(msg, 'cseq')}`,
      `Contact: <sip:${this.username}@${this.localIp}:${this.localPort}>`,
      'Content-Type: application/sdp',
      `Content-Length: ${Buffer.byteLength(sdp)}`,
      '',
      sdp
    ];
    this._sendRaw(okLines.join('\r\n'), rinfo.address, rinfo.port);
    this.onLog(`[sip] answered call ${callId} (${call.codec})`);
  }

  _endCall(callId) {
    const call = this.activeCalls.get(callId);
    if (!call) return;
    this.activeCalls.delete(callId);
    if (call.pacer) clearInterval(call.pacer);
    try { call.rtpSock.close(); } catch { /* ignore */ }
    try { call.gemini.close(); } catch { /* ignore */ }
    this.onLog(`[sip] ended call ${callId}`);
  }

  stop() {
    if (this.regTimer) clearInterval(this.regTimer);
    for (const id of [...this.activeCalls.keys()]) this._endCall(id);
    try { this.socket.close(); } catch { /* ignore */ }
  }
}

module.exports = { SipClient, parseSipMessage, parseDigestChallenge, buildAuthHeader, parseSdpRemote };
