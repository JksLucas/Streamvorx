const express = require("express");
const http = require("http");
const crypto = require("crypto");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");
const { Server } = require("socket.io");

// Em produção, defina ALLOWED_ORIGIN=https://seu-site.vercel.app
const ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const PORT = process.env.PORT || 3000;
const GRACE_MS = 15000; // tempo para o dono voltar antes de encerrar a sala
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const FRONTEND_DIR = path.resolve(__dirname, "../frontend");
const UPLOAD_DIR = path.join(__dirname, "uploads");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.use(cors({ origin: ORIGIN }));
app.get("/health", (_req, res) => res.json({ ok: true }));
app.use("/uploads", express.static(UPLOAD_DIR, { fallthrough: false }));
app.use(express.static(FRONTEND_DIR));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: ORIGIN } });

// ---------- Permissões (o servidor é a autoridade) ----------
const permissoes = {
  owner: ["player", "changeVideo", "closeRoom", "chat", "manageUsers", "upload", "shareScreen"],
  moderator: ["player", "chat", "changeVideo", "upload", "shareScreen"],
  participant: ["chat"],
};

function pode(room, user, acao) {
  if (permissoes[user.role]?.includes(acao)) return true;
  // se o dono liberar, todos controlam o player
  if (acao === "player" && room.settings.everyoneCanControl) return true;
  return false;
}

// ---------- Salas ----------
const rooms = new Map();

const letrasCodigo = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const numerosCodigo = "23456789";
function novoId() {
  let id;
  do {
    id = Array.from({ length: 3 }, () => letrasCodigo[crypto.randomInt(letrasCodigo.length)]).join("")
      + numerosCodigo[crypto.randomInt(numerosCodigo.length)]
      + letrasCodigo[crypto.randomInt(letrasCodigo.length)];
  } while (rooms.has(id));
  return id;
}
const novoToken = () => crypto.randomBytes(16).toString("hex");

function criarHashSenha(password) {
  if (!password) return null;
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function senhaValida(password, passwordHash) {
  if (!passwordHash) return true;
  if (!password) return false;
  const tentativa = crypto.scryptSync(password, passwordHash.salt, 64);
  const esperada = Buffer.from(passwordHash.hash, "hex");
  return tentativa.length === esperada.length && crypto.timingSafeEqual(tentativa, esperada);
}

function tempoAtual(state) {
  if (!state.playing) return state.time;
  return state.time + (Date.now() - state.updatedAt) / 1000;
}

function estadoPublico(room) {
  return { ...room.state, time: tempoAtual(room.state) };
}

function listaUsuarios(room) {
  return [...room.users.values()].map((u) => ({
    id: u.id,
    name: u.name,
    role: u.role,
  }));
}

function emitirUsuarios(room) {
  io.to(room.id).emit("room:users", listaUsuarios(room));
}

function fecharSala(roomId, motivo) {
  const room = rooms.get(roomId);
  if (!room) return;
  clearTimeout(room.closeTimer);
  io.to(roomId).emit("room:closed", { motivo });
  io.in(roomId).disconnectSockets(true);
  rooms.delete(roomId);
}

function contexto(socket) {
  const { roomId, userId } = socket.data || {};
  const room = rooms.get(roomId);
  const user = room?.users.get(userId);
  return room && user ? { room, user } : null;
}

function limparNome(nome) {
  return String(nome || "").trim().slice(0, 24) || "Anônimo";
}

const extensoesVideo = new Map([
  ["video/mp4", ".mp4"],
  ["video/webm", ".webm"],
  ["video/ogg", ".ogv"],
  ["video/quicktime", ".mov"],
  ["video/x-matroska", ".mkv"],
]);
const padraoArquivoUpload = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:mp4|webm|ogv|mov|mkv)$/i;

function nomeArquivoUpload(videoUrl) {
  if (!videoUrl) return null;
  let pathname;
  try {
    pathname = new URL(videoUrl, "http://streamvorx.local").pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith("/uploads/")) return null;
  const filename = pathname.slice("/uploads/".length);
  return padraoArquivoUpload.test(filename) ? filename : null;
}

app.post("/api/rooms/:roomId/video-upload", async (req, res) => {
  const room = rooms.get(String(req.params.roomId || "").toUpperCase());
  const token = req.get("x-room-token");
  const session = room?.tokens.get(token);
  const uploader = room?.users.get(session?.userId);
  if (!room || !session || !uploader || session.role !== uploader.role || !pode(room, uploader, "upload")) {
    return res.status(403).json({ ok: false, erro: "Somente o dono ou um moderador pode enviar vídeos." });
  }

  const mimeType = String(req.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const extension = extensoesVideo.get(mimeType);
  if (!extension) {
    return res.status(415).json({ ok: false, erro: "Formato não suportado. Use MP4, WebM, OGG, MOV ou MKV." });
  }

  const size = Number(req.get("content-length"));
  if (!Number.isFinite(size) || size <= 0) {
    return res.status(411).json({ ok: false, erro: "Não foi possível identificar o tamanho do arquivo." });
  }
  if (size > MAX_UPLOAD_BYTES) {
    return res.status(413).json({ ok: false, erro: "O arquivo excede o limite de 500 MB." });
  }

  const filename = `${crypto.randomUUID()}${extension}`;
  const destination = path.join(UPLOAD_DIR, filename);
  try {
    await pipeline(req, fs.createWriteStream(destination, { flags: "wx" }));
  } catch (error) {
    await fs.promises.rm(destination, { force: true }).catch(() => {});
    if (!res.headersSent) {
      const status = error.code === "ECONNRESET" ? 400 : 500;
      return res.status(status).json({ ok: false, erro: "O envio do vídeo não foi concluído." });
    }
    return;
  }

  const videoUrl = `/uploads/${filename}`;
  const videoAnterior = room.state.videoUrl;
  room.state = { videoUrl, playing: false, time: 0, updatedAt: Date.now() };
  io.to(room.id).emit("video:changed", estadoPublico(room));
  const arquivoAnterior = nomeArquivoUpload(videoAnterior);
  const continuaEmUso = arquivoAnterior && [...rooms.values()].some((outraSala) =>
    outraSala !== room && nomeArquivoUpload(outraSala.state.videoUrl) === arquivoAnterior
  );
  if (arquivoAnterior && arquivoAnterior !== filename && !continuaEmUso) {
    await fs.promises.rm(path.join(UPLOAD_DIR, arquivoAnterior), { force: true }).catch(() => {});
  }
  res.json({ ok: true, videoUrl });
});

// ---------- Eventos ----------
io.on("connection", (socket) => {
  // Criar sala: quem cria vira dono
  socket.on("room:create", ({ name, password } = {}, ack) => {
    password = String(password || "");
    if (password.length > 10) {
      return ack?.({ ok: false, erro: "A senha deve ter no máximo 10 caracteres." });
    }
    const roomId = novoId();
    const token = novoToken();
    const userId = crypto.randomUUID();

    const room = {
      id: roomId,
      ownerId: userId,
      passwordHash: criarHashSenha(password),
      settings: { everyoneCanControl: false },
      users: new Map(),
      tokens: new Map(), // token -> { userId, name, role }
      screenShareSocketId: null,
      state: { videoUrl: null, playing: false, time: 0, updatedAt: Date.now() },
      closeTimer: null,
    };

    const user = { id: userId, name: limparNome(name), role: "owner", socketId: socket.id, token };
    room.users.set(userId, user);
    room.tokens.set(token, { userId, name: user.name, role: "owner" });
    rooms.set(roomId, room);

    socket.join(roomId);
    socket.data = { roomId, userId };

    ack?.({
      ok: true,
      roomId,
      userId,
      token,
      role: "owner",
      state: estadoPublico(room),
      settings: room.settings,
      users: listaUsuarios(room),
    });
  });

  // Entrar numa sala (com ou sem token de sessão anterior)
  socket.on("room:join", ({ roomId, name, token, password } = {}, ack) => {
    roomId = String(roomId || "").trim().toUpperCase();
    const room = rooms.get(roomId);
    if (!room) return ack?.({ ok: false, erro: "Sala não encontrada" });
    let sessao = token ? room.tokens.get(token) : null;
    if (String(password || "").length > 10) {
      return ack?.({ ok: false, erro: "A senha deve ter no máximo 10 caracteres." });
    }
    if (!sessao && !senhaValida(String(password || ""), room.passwordHash)) {
      return ack?.({ ok: false, erro: "Senha incorreta ou não informada." });
    }

    let novoTokenUsuario = token;

    if (!sessao) {
      // O papel inicial sempre vem do servidor, nunca do cliente.
      novoTokenUsuario = novoToken();
      sessao = { userId: crypto.randomUUID(), name: limparNome(name), role: "participant" };
      room.tokens.set(novoTokenUsuario, sessao);
    }

    // se já havia uma aba antiga conectada com esse usuário, derruba
    const antigo = room.users.get(sessao.userId);
    if (antigo && antigo.socketId !== socket.id) {
      if (room.screenShareSocketId === antigo.socketId) {
        room.screenShareSocketId = null;
        io.to(room.id).emit("screen-share:stopped", { ownerSocketId: antigo.socketId });
      }
      io.sockets.sockets.get(antigo.socketId)?.disconnect(true);
    }

    const user = { id: sessao.userId, name: sessao.name, role: sessao.role, socketId: socket.id, token: novoTokenUsuario };
    room.users.set(user.id, user);

    // dono voltou a tempo: cancela o fechamento
    if (user.id === room.ownerId && room.closeTimer) {
      clearTimeout(room.closeTimer);
      room.closeTimer = null;
      io.to(roomId).emit("room:notice", { msg: "O dono voltou" });
    }

    socket.join(roomId);
    socket.data = { roomId, userId: user.id };

    const screenSharer = room.screenShareSocketId
      ? [...room.users.values()].find((participant) => participant.socketId === room.screenShareSocketId)
      : null;

    ack?.({
      ok: true,
      roomId,
      userId: user.id,
      token: novoTokenUsuario,
      role: user.role,
      state: estadoPublico(room),
      settings: room.settings,
      users: listaUsuarios(room),
      screenShare: screenSharer ? { ownerSocketId: screenSharer.socketId, ownerName: screenSharer.name } : null,
    });
    if (screenSharer) {
      io.to(screenSharer.socketId).emit("screen-share:peer-joined", { peerSocketId: socket.id, peerName: user.name });
    }
    emitirUsuarios(room);
  });

  socket.on("screen-share:start", (_data = {}, ack) => {
    const ctx = contexto(socket);
    if (!ctx) return ack?.({ ok: false, erro: "Entre em uma sala primeiro." });
    if (!pode(ctx.room, ctx.user, "shareScreen")) {
      return ack?.({ ok: false, erro: "Somente o dono ou um moderador pode compartilhar a tela." });
    }
    if (ctx.room.screenShareSocketId && ctx.room.screenShareSocketId !== socket.id) {
      return ack?.({ ok: false, erro: "Outra pessoa já está compartilhando a tela." });
    }

    ctx.room.screenShareSocketId = socket.id;
    const peers = [...ctx.room.users.values()]
      .filter((participant) => participant.socketId !== socket.id)
      .map((participant) => ({ socketId: participant.socketId, name: participant.name }));
    socket.to(ctx.room.id).emit("screen-share:started", { ownerSocketId: socket.id, ownerName: ctx.user.name });
    ack?.({ ok: true, peers });
  });

  socket.on("screen-share:stop", () => {
    const ctx = contexto(socket);
    if (!ctx || ctx.room.screenShareSocketId !== socket.id) return;
    ctx.room.screenShareSocketId = null;
    io.to(ctx.room.id).emit("screen-share:stopped", { ownerSocketId: socket.id });
  });

  socket.on("screen-share:signal", ({ targetSocketId, signal } = {}) => {
    const ctx = contexto(socket);
    if (!ctx || !ctx.room.screenShareSocketId || !targetSocketId || !signal) return;
    const target = [...ctx.room.users.values()].find((participant) => participant.socketId === targetSocketId);
    const isShareOwner = ctx.room.screenShareSocketId === socket.id;
    const signalIsSmall = JSON.stringify(signal).length <= 100000;
    if (!target || targetSocketId === socket.id || !signalIsSmall) return;
    if (!isShareOwner && targetSocketId !== ctx.room.screenShareSocketId) return;
    io.to(targetSocketId).emit("screen-share:signal", { fromSocketId: socket.id, signal });
  });

  // ----- Player -----
  const eventosPlayer = {
    "player:play": (room, { time }) => {
      room.state = { ...room.state, playing: true, time: Math.max(0, Number(time) || 0), updatedAt: Date.now() };
    },
    "player:pause": (room, { time }) => {
      room.state = { ...room.state, playing: false, time: Math.max(0, Number(time) || 0), updatedAt: Date.now() };
    },
    "player:seek": (room, { time }) => {
      room.state = { ...room.state, time: Math.max(0, Number(time) || 0), updatedAt: Date.now() };
    },
  };

  for (const [evento, aplicar] of Object.entries(eventosPlayer)) {
    socket.on(evento, (dados = {}) => {
      const ctx = contexto(socket);
      if (!ctx) return;
      if (!pode(ctx.room, ctx.user, "player")) {
        return socket.emit("erro", { msg: "Sem permissão" });
      }
      aplicar(ctx.room, dados);
      socket.to(ctx.room.id).emit("player:sync", estadoPublico(ctx.room));
    });
  }

  socket.on("video:change", ({ videoUrl } = {}, ack) => {
    const ctx = contexto(socket);
    if (!ctx) return ack?.({ ok: false, erro: "Entre em uma sala primeiro." });
    if (!pode(ctx.room, ctx.user, "changeVideo")) {
      return ack?.({ ok: false, erro: "Somente o dono pode trocar o vídeo." });
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(String(videoUrl || ""));
    } catch {
      return ack?.({ ok: false, erro: "Informe um link de vídeo válido." });
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      return ack?.({ ok: false, erro: "O link precisa começar com http:// ou https://." });
    }

    ctx.room.state = { videoUrl: parsedUrl.href, playing: false, time: 0, updatedAt: Date.now() };
    io.to(ctx.room.id).emit("video:changed", estadoPublico(ctx.room));
    ack?.({ ok: true });
  });

  // Apenas o dono altera as permissões da sala.
  socket.on("room:role:set", ({ userId, role } = {}, ack) => {
    const ctx = contexto(socket);
    if (!ctx || !pode(ctx.room, ctx.user, "manageUsers")) {
      return ack?.({ ok: false, erro: "Somente o dono pode alterar cargos." });
    }

    if (!['moderator', 'participant'].includes(role)) {
      return ack?.({ ok: false, erro: "Cargo inválido." });
    }

    const target = ctx.room.users.get(userId);
    if (!target || target.id === ctx.room.ownerId) {
      return ack?.({ ok: false, erro: "Participante não encontrado." });
    }

    target.role = role;
    const session = ctx.room.tokens.get(target.token);
    if (session) session.role = role;
    if (ctx.room.screenShareSocketId === target.socketId && !pode(ctx.room, target, "shareScreen")) {
      ctx.room.screenShareSocketId = null;
      io.to(ctx.room.id).emit("screen-share:stopped", { ownerSocketId: target.socketId });
    }
    emitirUsuarios(ctx.room);
    ack?.({ ok: true, users: listaUsuarios(ctx.room) });
  });

  // Somente o dono pode mudar as configurações de controle do player.
  socket.on("room:settings", ({ everyoneCanControl } = {}, ack) => {
    const ctx = contexto(socket);
    if (!ctx || ctx.user.role !== "owner") {
      return ack?.({ ok: false, erro: "Somente o dono pode alterar as configurações." });
    }
    ctx.room.settings.everyoneCanControl = !!everyoneCanControl;
    io.to(ctx.room.id).emit("room:settings", ctx.room.settings);
    ack?.({ ok: true, settings: ctx.room.settings });
  });

  // ----- Chat -----
  socket.on("chat:send", ({ text } = {}) => {
    const ctx = contexto(socket);
    if (!ctx || !pode(ctx.room, ctx.user, "chat")) return;
    const msg = String(text || "").trim().slice(0, 300);
    if (!msg) return;
    io.to(ctx.room.id).emit("chat:message", {
      name: ctx.user.name,
      role: ctx.user.role,
      text: msg,
      at: Date.now(),
    });
  });

  // ----- Sair / fechar -----
  socket.on("room:close", () => {
    const ctx = contexto(socket);
    if (!ctx || !pode(ctx.room, ctx.user, "closeRoom")) return;
    fecharSala(ctx.room.id, "O dono encerrou a sala");
  });

  socket.on("disconnect", () => {
    const ctx = contexto(socket);
    if (!ctx) return;
    const { room, user } = ctx;
    if (user.socketId !== socket.id) return; // já foi substituído por outra aba

    if (room.screenShareSocketId === socket.id) {
      room.screenShareSocketId = null;
      io.to(room.id).emit("screen-share:stopped", { ownerSocketId: socket.id });
    }

    room.users.delete(user.id);

    if (user.id === room.ownerId) {
      io.to(room.id).emit("room:notice", {
        msg: `O dono caiu. A sala fecha em ${GRACE_MS / 1000}s se ele não voltar`,
      });
      room.closeTimer = setTimeout(
        () => fecharSala(room.id, "O dono saiu"),
        GRACE_MS
      );
    }
    emitirUsuarios(room);
  });
});

server.listen(PORT, () => console.log("Rodando na porta", PORT));
