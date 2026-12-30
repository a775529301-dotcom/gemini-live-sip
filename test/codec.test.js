'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  decodeG711ToPcm16,
  encodePcm16ToG711,
  resample8kTo16k,
  resample24kTo8k
} = require('../src/codec');
const { parseSipMessage, parseDigestChallenge, parseSdpRemote } = require('../src/sip-client');

test('G.711 A-law round-trip preserves rough amplitude', () => {
  const input = new Int16Array([0, 500, -500, 4000, -4000, 12000, -12000]);
  const enc = encodePcm16ToG711(input, 'PCMA');
  const dec = decodeG711ToPcm16(enc, 'PCMA');
  assert.equal(dec.length, input.length);
  for (let i = 0; i < input.length; i++) {
    assert.ok(Math.abs(dec[i] - input[i]) < 512, `index ${i}: ${dec[i]} vs ${input[i]}`);
  }
});

test('resample 8k->16k and 24k->8k sizes match expected ratios', () => {
  const pcm8 = new Int16Array(160).fill(1000);
  const pcm16 = resample8kTo16k(pcm8);
  assert.equal(pcm16.length, 320);

  const pcm24 = new Int16Array(480).fill(-2000);
  const back8 = resample24kTo8k(pcm24);
  assert.equal(back8.length, 160);
  assert.equal(back8[0], -2000);
});

test('SIP digest & SDP parsers extract required fields', () => {
  const chall = parseDigestChallenge('Digest realm="sip.yemot.co.il", nonce="abc123", qop="auth"');
  assert.equal(chall.realm, 'sip.yemot.co.il');
  assert.equal(chall.nonce, 'abc123');
  assert.equal(chall.qop, 'auth');

  const sdp = 'v=0\r\nc=IN IP4 185.10.10.10\r\nm=audio 12340 RTP/AVP 8 0\r\n';
  const remote = parseSdpRemote(sdp);
  assert.deepEqual(remote, { ip: '185.10.10.10', port: 12340, pt: 8, codec: 'PCMA' });

  const sip = parseSipMessage('SIP/2.0 200 OK\r\nCSeq: 1 REGISTER\r\n\r\n');
  assert.equal(sip.isResponse, true);
  assert.equal(sip.headers.cseq[0], '1 REGISTER');
});
