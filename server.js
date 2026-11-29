const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.SERVER_PORT || process.env.PORT || 8080;
const MAX_PLAYERS = 4;
const LEVELS_FILE = path.join(__dirname, "levels.json");

const rooms = new Map();

function genLevelId() {
  const chars = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const part = () => Array.from({ length: 3 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `${part()}-${part()}-${part()}`;
}

function defaultLevels() {
  return [
    {
      id: "GAL-001-SMW",
      title: "Pradera Clásica 1-1",
      description: "¡Un nivel tradicional de Super Mario World para calentar motores!",
      style: "smw",
      theme: "overworld",
      tags: ["Tradicional", "Estándar"],
      author: "GalaxyTeam",
      date: "29/11/2026  10:00",
      hearts: 15,
      plays: 60,
      clears: 42,
      record_ms: 24500,
      record_holder: "Mario",
      data: { style: "smw", theme: "overworld", time: 300, tiles: [], enemies: [] },
    },
    {
      id: "PUZ-78W-HD5",
      title: "Up in the Corner Puzzle",
      description: "Encuentra la llave escondida en la esquina usando el caparazón.",
      style: "smb",
      theme: "underground",
      tags: ["Puzle", "---"],
      author: "STEVOOOOOO",
      date: "28/11/2026  18:30",
      hearts: 4,
      plays: 63,
      clears: 15,
      record_ms: 59499,
      record_holder: "ruankzz",
      data: { style: "smb", theme: "underground", time: 300, tiles: [], enemies: [] },
    },
    {
      id: "3DS-W22-MB3",
      title: "3DS W2-2",
      description: "Salta entre plataformas flotantes en el cielo de SMB3.",
      style: "smb3",
      theme: "sky",
      tags: ["Tradicional", "---"],
      author: "vivirexti#",
      date: "27/11/2026  22:44",
      hearts: 13,
      plays: 62,
      clears: 28,
      record_ms: 41200,
      record_holder: "Luigi",
      data: { style: "smb3", theme: "sky", time: 300, tiles: [], enemies: [] },
    },
  ];
}

function loadLevels() {
  try {
    if (fs.existsSync(LEVELS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEVELS_FILE, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  const seeded = defaultLevels();
  saveLevels(seeded);
  return seeded;
}

function saveLevels(list) {
  try {
    fs.writeFileSync(LEVELS_FILE, JSON.stringify(list), "utf8");
  } catch {}
}

let worldLevels = loadLevels();

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

function sendHttpJson(res, status, obj) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  const u = new URL(req.url, `http://localhost:${PORT}`);
  if (u.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
    return;
  }

  if (u.pathname === "/levels" && req.method === "GET") {
    const tab = (u.searchParams.get("tab") || "prometedores").toLowerCase();
    const q = (u.searchParams.get("q") || "").trim().toLowerCase();
    const style = (u.searchParams.get("style") || "").trim().toLowerCase();
    const page = Math.max(1, parseInt(u.searchParams.get("page") || "1", 10) || 1);
    const pageSize = 10;

    let list = worldLevels.slice();
    if (q) {
      list = list.filter(
        (lv) =>
          lv.title.toLowerCase().includes(q) ||
          lv.id.toLowerCase().includes(q) ||
          lv.author.toLowerCase().includes(q)
      );
    }
    if (style) {
      list = list.filter((lv) => lv.style.toLowerCase() === style);
    }
    if (tab === "populares") {
      list.sort((a, b) => (b.hearts || 0) - (a.hearts || 0));
    } else if (tab === "novedades") {
      list.reverse();
    } else if (tab === "prometedores") {
      list.sort((a, b) => (b.plays || 0) - (a.plays || 0));
    }

    const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
    const slice = list.slice((page - 1) * pageSize, page * pageSize);
    sendHttpJson(res, 200, { ok: true, page, totalPages, levels: slice });
    return;
  }

  if (u.pathname === "/levels" && req.method === "POST") {
    const body = await readJsonBody(req);
    const title = String(body.title || "Nivel sin título").slice(0, 36);
    const lv = {
      id: genLevelId(),
      title,
      description: String(body.description || "").slice(0, 140),
      style: String(body.style || "smw"),
      theme: String(body.theme || "overworld"),
      tags: Array.isArray(body.tags) && body.tags.length ? body.tags.slice(0, 2) : ["Tradicional", "---"],
      author: String(body.author || "Jugador").slice(0, 20),
      date: new Date().toLocaleDateString("es-ES") + "  " + new Date().toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }),
      hearts: 0,
      plays: 0,
      clears: 0,
      record_ms: 0,
      record_holder: "",
      data: body.data || {},
    };
    worldLevels.push(lv);
    saveLevels(worldLevels);
    sendHttpJson(res, 201, { ok: true, level: lv });
    return;
  }

  const likeMatch = u.pathname.match(/^\/levels\/([^/]+)\/like$/);
  if (likeMatch && req.method === "POST") {
    const lv = worldLevels.find((x) => x.id === likeMatch[1]);
    if (!lv) return sendHttpJson(res, 404, { ok: false });
    lv.hearts = (lv.hearts || 0) + 1;
    saveLevels(worldLevels);
    sendHttpJson(res, 200, { ok: true, hearts: lv.hearts });
    return;
  }

  const playMatch = u.pathname.match(/^\/levels\/([^/]+)\/play$/);
  if (playMatch && req.method === "POST") {
    const body = await readJsonBody(req);
    const lv = worldLevels.find((x) => x.id === playMatch[1]);
    if (!lv) return sendHttpJson(res, 404, { ok: false });
    lv.plays = (lv.plays || 0) + 1;
    if (body.cleared) {
      lv.clears = (lv.clears || 0) + 1;
      const ms = parseInt(body.time_ms || "0", 10) || 0;
      if (ms > 0 && (!lv.record_ms || ms < lv.record_ms)) {
        lv.record_ms = ms;
        lv.record_holder = String(body.player || "Jugador").slice(0, 20);
      }
    }
    saveLevels(worldLevels);
    sendHttpJson(res, 200, { ok: true, level: lv });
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
