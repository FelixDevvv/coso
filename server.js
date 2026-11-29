const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.SERVER_PORT || process.env.PORT || 8080;
const MAX_PLAYERS = 4;

const rooms = new Map();

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Galaxy Maker Relay Server");
});

const wss = new WebSocketServer({ server });

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

function cleanupClient(ws) {
  const code = ws._roomCode;
  const peerId = ws._peerId;
  if (!code || !rooms.has(code)) return;
  const room = rooms.get(code);

  if (peerId === 1) {
    for (const [id, client] of room.peers.entries()) {
      if (id !== 1) {
        sendJson(client, { type: "room_closed", msg: "El host cerró la sala" });
        client._roomCode = null;
        client.close();
      }
    }
    rooms.delete(code);
  } else {
    room.peers.delete(peerId);
    const host = room.peers.get(1);
    if (host) {
      sendJson(host, { type: "peer_disconnected", id: peerId });
    }
    for (const [id, client] of room.peers.entries()) {
      if (id !== 1 && id !== peerId) {
        sendJson(client, { type: "peer_disconnected", id: peerId });
      }
    }
  }
  ws._roomCode = null;
  ws._peerId = 0;
}

wss.on("connection", (ws) => {
  ws._roomCode = null;
  ws._peerId = 0;

  ws.on("message", (data, isBinary) => {
    if (!isBinary) {
      let msg;
      try {
        msg = JSON.parse(data.toString("utf8"));
      } catch {
        return;
      }

      if (msg.type === "host") {
        const code = String(msg.code || "").trim().toUpperCase();
        if (!code) {
          sendJson(ws, { type: "error", msg: "Código inválido" });
          return;
        }
        if (rooms.has(code)) {
          sendJson(ws, { type: "error", msg: "Ya existe una sala con ese código" });
          return;
        }
        const room = {
          code,
          nextId: 2,
          peers: new Map([[1, ws]]),
        };
        rooms.set(code, room);
        ws._roomCode = code;
        ws._peerId = 1;
        sendJson(ws, { type: "hosted", code, id: 1 });
        return;
      }

      if (msg.type === "join") {
        const code = String(msg.code || "").trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendJson(ws, { type: "error", msg: "No se encontró la sala " + code });
          return;
        }
        if (room.peers.size >= MAX_PLAYERS) {
          sendJson(ws, { type: "error", msg: "La sala está llena" });
          return;
        }
        const peerId = room.nextId++;
        room.peers.set(peerId, ws);
        ws._roomCode = code;
        ws._peerId = peerId;

        const existingIds = Array.from(room.peers.keys()).filter((id) => id !== peerId);
        sendJson(ws, { type: "joined", code, id: peerId, peers: existingIds });

        for (const [id, client] of room.peers.entries()) {
          if (id !== peerId) {
            sendJson(client, { type: "peer_connected", id: peerId });
          }
        }
        return;
      }

      if (msg.type === "ping") {
        sendJson(ws, { type: "pong" });
      }
      return;
    }

    const code = ws._roomCode;
    const fromId = ws._peerId;
    if (!code || !fromId || !rooms.has(code)) return;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length < 4) return;

    const targetId = buf.readInt32LE(0);
    const payload = buf.subarray(4);

    const out = Buffer.allocUnsafe(4 + payload.length);
    out.writeInt32LE(fromId, 0);
    payload.copy(out, 4);

    const room = rooms.get(code);
    if (targetId === 0) {
      for (const [id, client] of room.peers.entries()) {
        if (id !== fromId && client.readyState === 1) {
          client.send(out, { binary: true });
        }
      }
    } else if (targetId < 0) {
      const excludeId = -targetId;
      for (const [id, client] of room.peers.entries()) {
        if (id !== fromId && id !== excludeId && client.readyState === 1) {
          client.send(out, { binary: true });
        }
      }
    } else {
      const target = room.peers.get(targetId);
      if (target && target.readyState === 1) {
        target.send(out, { binary: true });
      }
    }
  });

  ws.on("close", () => cleanupClient(ws));
  ws.on("error", () => cleanupClient(ws));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Galaxy Maker Relay listening on 0.0.0.0:${PORT}`);
});
