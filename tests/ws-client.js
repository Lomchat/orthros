// A raw WebSocket client for the server's tests (the ports' relays and gateways).
import http from 'node:http';
import { randomBytes } from 'node:crypto';

/** A raw WebSocket client (the Origin header set at will): send() binary messages (text ones: send(text, true)), receive() the next binary one, receiveText() the next text one. */
export function wsConnect(url, origin = new URL(url).origin, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', Origin: origin, 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), ...headers } });
    req.on('error', reject);
    req.on('response', (res) => { res.resume(); reject(new Error(`HTTP ${res.statusCode}`)); });
    req.on('upgrade', (_res, socket, head) => {
      let buf = head; const waiting = [], queued = [], textWaiting = [], texts = [];
      const next = (q, w) => (q.length ? Promise.resolve(q.shift()) : new Promise((done, fail) => { const tm = setTimeout(() => fail(new Error('timeout')), 3000); w.push((m) => { clearTimeout(tm); done(m); }); }));
      const parse = (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 2) {
          let len = buf[1] & 127, o = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); o = 4; }
          if (buf.length < o + len) return;
          const msg = Buffer.from(buf.subarray(o, o + len)), op = buf[0] & 15; buf = buf.subarray(o + len);
          if (op === 1) { const t = msg.toString('utf8'); if (textWaiting.length) textWaiting.shift()(t); else texts.push(t); continue; }
          if (op !== 2) continue;
          if (waiting.length) waiting.shift()(msg); else queued.push(msg);
        }
      };
      // (what came with the handshake's answer — a server that speaks first — read too)
      socket.on('data', parse); buf = Buffer.alloc(0); parse(head);
      resolve({
        send(payload, text = false) {
          const data = Buffer.from(payload), mask = randomBytes(4), head2 = Buffer.alloc(data.length < 126 ? 2 : 4);
          head2[0] = text ? 0x81 : 0x82;
          if (data.length < 126) head2[1] = 0x80 | data.length; else { head2[1] = 0x80 | 126; head2.writeUInt16BE(data.length, 2); }
          for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
          socket.write(Buffer.concat([head2, mask, data]));
        },
        receive: () => next(queued, waiting),
        receiveText: () => next(texts, textWaiting),
        close: () => socket.destroy(),
      });
    });
  });
}
