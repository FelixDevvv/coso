const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const nodemailer = require("nodemailer");
const { WebSocketServer } = require("ws");

const PORT = process.env.SERVER_PORT || process.env.PORT || 8080;
const MAX_PLAYERS = 4;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const LEVELS_FILE = path.join(DATA_DIR, "levels.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || "").replace(/\/+$/, "");
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";

const rooms = new Map();
const pendingCodes = new Map();

async function cloudGet(key) {
  try {
    if (FIREBASE_DB_URL) {
      const r = await fetch(`${FIREBASE_DB_URL}/${key}.json`);
      if (r.ok) {
        const d = await r.json();
        return Array.isArray(d) ? d : null;
      }
    } else if (UPSTASH_URL && UPSTASH_TOKEN) {
      const r = await fetch(`${UPSTASH_URL}/get/${key}`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
      });
      if (r.ok) {
        const d = await r.json();
        if (d && typeof d.result === "string") {
          const parsed = JSON.parse(d.result);
          return Array.isArray(parsed) ? parsed : null;
        }
      }
    }
  } catch (e) {
    console.error("[CLOUD GET ERR]", key, e.message);
  }
  return null;
}

async function cloudSet(key, val) {
  try {
    if (FIREBASE_DB_URL) {
      await fetch(`${FIREBASE_DB_URL}/${key}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(val),
      });
    } else if (UPSTASH_URL && UPSTASH_TOKEN) {
      await fetch(`${UPSTASH_URL}/set/${key}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${UPSTASH_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(JSON.stringify(val)),
      });
    }
  } catch (e) {
    console.error("[CLOUD SET ERR]", key, e.message);
  }
}

function loadUsers() {
  try {
    if (fs.existsSync(USERS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function saveUsers(list) {
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(list), "utf8");
  } catch {}
  cloudSet("users", list);
}

let usersDb = loadUsers();

function hashPassword(pw, salt) {
  const s = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(pw), s, 32).toString("hex");
  return `${s}:${hash}`;
}

function verifyPassword(pw, stored) {
  const parts = String(stored || "").split(":");
  if (parts.length !== 2) return false;
  const h = crypto.scryptSync(String(pw), parts[0], 32).toString("hex");
  return h === parts[1];
}

async function sendGmailCode(toEmail, code, mode) {
  const ejsService = process.env.EMAILJS_SERVICE_ID || "service_h33gmj1";
  const ejsTemplate = process.env.EMAILJS_TEMPLATE_ID || "template_ree0crs";
  const ejsPublic = process.env.EMAILJS_PUBLIC_KEY || "oen4J-hJIggF0WLb1";
  const ejsPrivate = process.env.EMAILJS_PRIVATE_KEY || "3KW9scNDdhwvtROuEvxqs";
  if (ejsTemplate && ejsPublic) {
    const body = {
      service_id: ejsService,
      template_id: ejsTemplate,
      user_id: ejsPublic,
      template_params: {
        to_email: toEmail,
        email: toEmail,
        code: code,
        mode: mode === "register" ? "registro" : "inicio de sesión",
        from_email: "contacto@vishubi.qzz.io",
      },
    };
    if (ejsPrivate) body.accessToken = ejsPrivate;
    const resp = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const errTxt = await resp.text();
      console.error("[EMAILJS ERR]", resp.status, errTxt);
      throw new Error("EmailJS error: " + resp.status);
    }
    return { sent: true };
  }

  const gUser = process.env.GMAIL_USER || "";
  const gPass = process.env.GMAIL_PASS || "";
  if (!gUser || !gPass) {
    console.log(`[AUTH] Código para ${toEmail} (${mode}): ${code}`);
    return { sent: false, reason: "missing_env" };
  }
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: { user: gUser, pass: gPass },
  });
  const subj = mode === "register" ? "Verifica tu cuenta de Galaxy Maker" : "Código de inicio de sesión - Galaxy Maker";
  await transporter.sendMail({
    from: `"Galaxy Maker" <${gUser}>`,
    to: toEmail,
    subject: subj,
    html: `<div style="font-family:sans-serif;padding:20px;background:#1a2238;color:#fff;border-radius:12px;">
      <h2 style="color:#f5c816;">Galaxy Maker</h2>
      <p>Tu código de verificación es:</p>
      <div style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#f5c816;padding:12px 0;">${code}</div>
      <p style="font-size:12px;color:#bbb;">Expira en 10 minutos.</p>
    </div>`,
  });
  return { sent: true };
}

function genLevelId() {
  const chars = "0123456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const part = () => Array.from({ length: 3 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `${part()}-${part()}-${part()}`;
}

function defaultLevels() {
  return [];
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
  cloudSet("levels", list);
}

let worldLevels = loadLevels();

(async () => {
  const cLevels = await cloudGet("levels");
  if (cLevels) {
    worldLevels = cLevels;
    try {
      fs.writeFileSync(LEVELS_FILE, JSON.stringify(worldLevels), "utf8");
    } catch {}
    console.log(`[CLOUD] Loaded ${worldLevels.length} levels`);
  }
  const cUsers = await cloudGet("users");
  if (cUsers) {
    usersDb = cUsers;
    try {
      fs.writeFileSync(USERS_FILE, JSON.stringify(usersDb), "utf8");
    } catch {}
    console.log(`[CLOUD] Loaded ${usersDb.length} users`);
  }
})();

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

  if (u.pathname === "/auth/register" && req.method === "POST") {
    const body = await readJsonBody(req);
    const username = String(body.username || "").trim().slice(0, 20);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (username.length < 3 || !email.endsWith("@gmail.com") || password.length < 4) {
      return sendHttpJson(res, 400, { ok: false, msg: "Usa un usuario (3+ letras), correo @gmail.com y contraseña (4+)." });
    }
    const existing = usersDb.find((x) => (x.email === email || x.username.toLowerCase() === username.toLowerCase()) && x.verified);
    if (existing) {
      return sendHttpJson(res, 409, { ok: false, msg: "Ese usuario o Gmail ya está registrado." });
    }
    usersDb = usersDb.filter((x) => x.email !== email);
    usersDb.push({ username, email, passwordHash: hashPassword(password), verified: false });
    saveUsers(usersDb);
    const code = String(Math.floor(100000 + Math.random() * 900000));
    pendingCodes.set(email, { code, expiresAt: Date.now() + 10 * 60 * 1000, mode: "register", username });
    try {
      await sendGmailCode(email, code, "register");
    } catch (err) {
      return sendHttpJson(res, 500, { ok: false, msg: "No se pudo enviar el correo a Gmail." });
    }
    return sendHttpJson(res, 200, { ok: true, needs_verify: true, email, username });
  }

  if (u.pathname === "/auth/login" && req.method === "POST") {
    const body = await readJsonBody(req);
    const ident = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    const user = usersDb.find((x) => x.verified && (x.username.toLowerCase() === ident || x.email === ident));
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return sendHttpJson(res, 401, { ok: false, msg: "Usuario o contraseña incorrectos." });
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    pendingCodes.set(user.email, { code, expiresAt: Date.now() + 10 * 60 * 1000, mode: "login", username: user.username });
    try {
      await sendGmailCode(user.email, code, "login");
    } catch {
      return sendHttpJson(res, 500, { ok: false, msg: "No se pudo enviar el código a tu Gmail." });
    }
    return sendHttpJson(res, 200, { ok: true, needs_verify: true, email: user.email, username: user.username });
  }

  if (u.pathname === "/auth/verify" && req.method === "POST") {
    const body = await readJsonBody(req);
    const email = String(body.email || "").trim().toLowerCase();
    const code = String(body.code || "").trim();
    const entry = pendingCodes.get(email);
    if (!entry || entry.code !== code || Date.now() > entry.expiresAt) {
      return sendHttpJson(res, 400, { ok: false, msg: "Código inválido o expirado." });
    }
    pendingCodes.delete(email);
    const user = usersDb.find((x) => x.email === email);
    if (!user) return sendHttpJson(res, 404, { ok: false, msg: "Usuario no encontrado." });
    user.verified = true;
    saveUsers(usersDb);
    const token = crypto.randomBytes(24).toString("hex");
    return sendHttpJson(res, 200, { ok: true, username: user.username, email: user.email, token });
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
      thumbnail_b64: String(body.thumbnail_b64 || (body.data && body.data.thumbnail_b64) || ""),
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

  const dislikeMatch = u.pathname.match(/^\/levels\/([^/]+)\/dislike$/);
  if (dislikeMatch && req.method === "POST") {
    const lv = worldLevels.find((x) => x.id === dislikeMatch[1]);
    if (!lv) return sendHttpJson(res, 404, { ok: false });
    lv.dislikes = (lv.dislikes || 0) + 1;
    saveLevels(worldLevels);
    sendHttpJson(res, 200, { ok: true, dislikes: lv.dislikes });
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

  const delMatch = u.pathname.match(/^\/levels\/([^/]+)(?:\/delete)?$/);
  if (delMatch && (req.method === "DELETE" || (req.method === "POST" && u.pathname.endsWith("/delete")))) {
    const body = await readJsonBody(req);
    const idx = worldLevels.findIndex((x) => x.id === delMatch[1]);
    if (idx === -1) return sendHttpJson(res, 404, { ok: false, msg: "Nivel no encontrado" });
    const reqAuthor = String(body.author || "").trim().toLowerCase();
    const lvAuthor = String(worldLevels[idx].author || "").trim().toLowerCase();
    if (reqAuthor && lvAuthor && reqAuthor !== lvAuthor) {
      return sendHttpJson(res, 403, { ok: false, msg: "Solo el autor puede borrar este nivel" });
    }
    const [removed] = worldLevels.splice(idx, 1);
    saveLevels(worldLevels);
    sendHttpJson(res, 200, { ok: true, deleted: removed.id });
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
