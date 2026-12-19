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
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ROOM_VIDEO_FILES = 2;
const MAX_ROOM_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
const FRONTEND_DIR = path.resolve(__dirname, "../frontend");
const UPLOAD_DIR = path.join(__dirname, "uploads");
const UPLOAD_TEMP_DIR = path.join(__dirname, "upload-temp");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true });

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

function estadoUploads(room) {
  return {
    files: room.uploads.map((file) => ({ ...file })),
    active: room.activeUpload ? { ...room.activeUpload } : null,
  };
}

function emitirUploads(room) {
  io.to(room.id).emit("room:uploads", estadoUploads(room));
}

function nomeArquivoArmazenado(videoUrl) {
  try {
    const pathname = new URL(videoUrl, "http://streamvorx.local").pathname;
    if (!pathname.startsWith("/uploads/")) return null;
    const filename = path.posix.basename(pathname);
    return filename && filename === pathname.slice("/uploads/".length) ? filename : null;
  } catch {
    return null;
  }
}

async function apagarArquivoFisico(filePath) {
  try {
    await fs.promises.rm(filePath, { force: true, maxRetries: 8, retryDelay: 250 });
    await fs.promises.access(filePath);
    return false;
  } catch (error) {
    return error.code === "ENOENT";
  }
}

async function apagarArquivosDaSala(room) {
  const fileNames = new Set(room.uploads.map((file) => nomeArquivoArmazenado(file.videoUrl)).filter(Boolean));
  const partialPaths = [...room.uploadSessions.values()].map((session) => session.tempPath);

  try {
    const partialFiles = await fs.promises.readdir(UPLOAD_TEMP_DIR);
    partialFiles
      .filter((filename) => filename.startsWith(`${room.id}-`) && filename.endsWith(".part"))
      .forEach((filename) => partialPaths.push(path.join(UPLOAD_TEMP_DIR, filename)));
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Não foi possível listar uploads temporários:", error);
  }

  await Promise.all(partialPaths.map(async (filePath) => {
    if (!await apagarArquivoFisico(filePath)) console.error("Não foi possível apagar upload temporário:", filePath);
  }));

  const stillReferenced = (filename) => [...rooms.values()].some((otherRoom) => {
    if (nomeArquivoArmazenado(otherRoom.state.videoUrl) === filename) return true;
    return otherRoom.uploads.some((file) => nomeArquivoArmazenado(file.videoUrl) === filename);
  });
  await Promise.all([...fileNames].filter((filename) => !stillReferenced(filename)).map((filename) =>
    apagarArquivoFisico(path.join(UPLOAD_DIR, filename)).then((removed) => {
      if (!removed) console.error("Não foi possível apagar vídeo da sala:", filename);
    })
  ));

  room.uploads.length = 0;
  room.uploadSessions.clear();
  room.activeUpload = null;
}

function fecharSala(roomId, motivo) {
  const room = rooms.get(roomId);
  if (!room) return;
  clearTimeout(room.closeTimer);
  io.to(roomId).emit("room:closed", { motivo });
  io.in(roomId).disconnectSockets(true);
  rooms.delete(roomId);
  void apagarArquivosDaSala(room).catch((error) => console.error("Falha ao limpar arquivos da sala:", error));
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
app.post("/api/rooms/:roomId/video-upload", async (req, res) => {
  res.status(410).json({ ok: false, erro: "Use o envio retomável de vídeos da sala." });
});

function autenticarUpload(req, res) {
  const room = rooms.get(String(req.params.roomId || "").toUpperCase());
  const token = req.get("x-room-token");
  const session = room?.tokens.get(token);
  const uploader = room?.users.get(session?.userId);
  if (!room || !session || !uploader || session.role !== uploader.role || !pode(room, uploader, "upload")) {
    res.status(403).json({ ok: false, erro: "Somente o dono ou um moderador pode enviar vídeos." });
    return null;
  }
  return { room, uploader };
}

function nomeSeguroUpload(value) {
  const parts = String(value || "video").replace(/\\/g, "/").split("/");
  return (parts.pop() || "video").replace(/[\u0000-\u001f<>:\"|?*]/g, "_").slice(0, 120) || "video";
}

async function bytesRecebidos(session) {
  try { return (await fs.promises.stat(session.tempPath)).size; }
  catch { return 0; }
}

app.post("/api/rooms/:roomId/video-uploads/start", express.json({ limit: "16kb" }), async (req, res) => {
  const ctx = autenticarUpload(req, res);
  if (!ctx) return;
  const uploadId = String(req.body?.uploadId || "");
  const fileName = nomeSeguroUpload(req.body?.fileName);
  const fileSize = Number(req.body?.fileSize);
  const mimeType = String(req.body?.mimeType || "").toLowerCase();
  const extension = extensoesVideo.get(mimeType);
  if (!/^[0-9a-f-]{36}$/i.test(uploadId) || !extension) {
    return res.status(400).json({ ok: false, erro: "Arquivo ou identificador de envio inválido." });
  }
  if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > MAX_UPLOAD_BYTES) {
    return res.status(413).json({ ok: false, erro: "O arquivo precisa ter até 2 GB." });
  }

  const { room, uploader } = ctx;
  if (room.uploads.length >= MAX_ROOM_VIDEO_FILES) {
    return res.status(409).json({ ok: false, erro: "A sala já tem 2 vídeos. Apague um vídeo anterior antes de enviar outro." });
  }
  const storedBytes = room.uploads.reduce((total, file) => total + file.fileSize, 0);
  if (storedBytes + fileSize > MAX_ROOM_VIDEO_BYTES) {
    return res.status(413).json({ ok: false, erro: "A sala permite até 2 GB de vídeos. Apague um vídeo anterior para liberar espaço." });
  }
  if (room.activeUpload && room.activeUpload.uploadId !== uploadId) {
    return res.status(409).json({
      ok: false,
      erro: `${room.activeUpload.uploaderName} já está enviando “${room.activeUpload.fileName}”. Aguarde esse envio terminar.`,
    });
  }

  let session = room.uploadSessions.get(uploadId);
  if (session) {
    if (session.uploaderId !== uploader.id || session.fileName !== fileName || session.fileSize !== fileSize || session.mimeType !== mimeType) {
      return res.status(409).json({ ok: false, erro: "Esse envio pertence a outro arquivo ou participante." });
    }
    if (session.receiving) return res.status(409).json({ ok: false, erro: "Um trecho do arquivo ainda está sendo recebido." });
    session.received = await bytesRecebidos(session);
  } else {
    session = {
      uploadId,
      fileName,
      fileSize,
      mimeType,
      extension,
      uploaderId: uploader.id,
      uploaderName: uploader.name,
      tempPath: path.join(UPLOAD_TEMP_DIR, `${room.id}-${uploadId}.part`),
      received: 0,
      receiving: false,
      startedAt: Date.now(),
    };
    room.uploadSessions.set(uploadId, session);
  }

  room.activeUpload = {
    uploadId,
    fileName: session.fileName,
    fileSize: session.fileSize,
    received: session.received,
    uploaderId: session.uploaderId,
    uploaderName: session.uploaderName,
    status: "uploading",
  };
  emitirUploads(room);
  res.json({ ok: true, uploadId, received: session.received, fileSize: session.fileSize });
});

app.get("/api/rooms/:roomId/video-uploads/:uploadId/status", (req, res) => {
  const ctx = autenticarUpload(req, res);
  if (!ctx) return;
  const session = ctx.room.uploadSessions.get(String(req.params.uploadId || ""));
  if (!session || session.uploaderId !== ctx.uploader.id) {
    return res.status(404).json({ ok: false, erro: "Envio retomável não encontrado. Selecione o arquivo novamente." });
  }
  bytesRecebidos(session).then((received) => {
    session.received = received;
    if (ctx.room.activeUpload?.uploadId === session.uploadId) {
      ctx.room.activeUpload.received = received;
      emitirUploads(ctx.room);
    }
    res.json({ ok: true, received, fileSize: session.fileSize });
  }).catch(() => res.status(500).json({ ok: false, erro: "Não foi possível conferir o progresso do envio." }));
});

app.put("/api/rooms/:roomId/video-uploads/:uploadId/chunk", async (req, res) => {
  const ctx = autenticarUpload(req, res);
  if (!ctx) return;
  const session = ctx.room.uploadSessions.get(String(req.params.uploadId || ""));
  if (!session || session.uploaderId !== ctx.uploader.id || ctx.room.activeUpload?.uploadId !== session.uploadId) {
    return res.status(404).json({ ok: false, erro: "Envio retomável não encontrado." });
  }
  if (session.receiving) return res.status(409).json({ ok: false, erro: "Um trecho do arquivo já está sendo recebido." });

  const range = String(req.get("content-range") || "").match(/^bytes (\d+)-(\d+)\/(\d+)$/);
  if (!range) return res.status(400).json({ ok: false, erro: "Faixa de bytes inválida." });
  const start = Number(range[1]);
  const end = Number(range[2]);
  const total = Number(range[3]);
  const chunkSize = end - start + 1;
  const diskOffset = await bytesRecebidos(session);
  if (total !== session.fileSize || start !== diskOffset || chunkSize <= 0 || chunkSize > MAX_UPLOAD_CHUNK_BYTES || end >= total) {
    session.received = diskOffset;
    return res.status(409).json({ ok: false, erro: "O trecho não corresponde ao progresso salvo.", received: diskOffset });
  }

  session.receiving = true;
  try {
    let chunkBytes = 0;
    const chunkLimit = new Transform({
      transform(chunk, _encoding, callback) {
        chunkBytes += chunk.length;
        if (chunkBytes > MAX_UPLOAD_CHUNK_BYTES) callback(new Error("O trecho excede 4 MB."));
        else callback(null, chunk);
      },
    });
    await pipeline(req, chunkLimit, fs.createWriteStream(session.tempPath, { flags: "a" }));
    if (rooms.get(ctx.room.id) !== ctx.room) {
      await fs.promises.rm(session.tempPath, { force: true }).catch(() => {});
      ctx.room.uploadSessions.delete(session.uploadId);
      return res.status(410).json({ ok: false, erro: "A sala foi encerrada; o upload foi apagado." });
    }
    const received = await bytesRecebidos(session);
    if (received !== end + 1) {
      session.received = received;
      return res.status(400).json({ ok: false, erro: "O trecho chegou incompleto; você pode continuar do progresso salvo.", received });
    }

    session.received = received;
    ctx.room.activeUpload.received = received;
    if (received === session.fileSize) {
      const storedName = `${crypto.randomUUID()}${session.extension}`;
      const videoUrl = `/uploads/${storedName}`;
      const destination = path.join(UPLOAD_DIR, storedName);
      await fs.promises.rename(session.tempPath, destination);
      if (rooms.get(ctx.room.id) !== ctx.room) {
        await fs.promises.rm(destination, { force: true }).catch(() => {});
        ctx.room.uploadSessions.delete(session.uploadId);
        return res.status(410).json({ ok: false, erro: "A sala foi encerrada; o upload foi apagado." });
      }
      const readyFile = {
        id: session.uploadId,
        fileName: session.fileName,
        uploaderName: session.uploaderName,
        videoUrl,
        fileSize: session.fileSize,
        uploadedAt: Date.now(),
      };
      ctx.room.uploads.push(readyFile);
      ctx.room.uploadSessions.delete(session.uploadId);
      ctx.room.activeUpload = null;
      io.to(ctx.room.id).emit("room:upload:ready", readyFile);
      emitirUploads(ctx.room);
      return res.json({ ok: true, received, ready: true, file: readyFile });
    }

    emitirUploads(ctx.room);
    res.json({ ok: true, received, ready: false });
  } catch (error) {
    session.received = await bytesRecebidos(session);
    if (rooms.get(ctx.room.id) !== ctx.room) {
      await fs.promises.rm(session.tempPath, { force: true }).catch(() => {});
      ctx.room.uploadSessions.delete(session.uploadId);
    } else if (ctx.room.activeUpload?.uploadId === session.uploadId) {
      ctx.room.activeUpload.received = session.received;
      emitirUploads(ctx.room);
    }
    if (!res.headersSent) res.status(400).json({ ok: false, erro: "O trecho falhou; o envio pode continuar do progresso salvo.", received: session.received });
  } finally {
    session.receiving = false;
  }
});

app.delete("/api/rooms/:roomId/video-uploads/:uploadId", async (req, res) => {
  const ctx = autenticarUpload(req, res);
  if (!ctx) return;
  const fileIndex = ctx.room.uploads.findIndex((file) => file.id === String(req.params.uploadId || ""));
  if (fileIndex < 0) return res.status(404).json({ ok: false, erro: "Vídeo não encontrado nesta sala." });

  const file = ctx.room.uploads[fileIndex];
  const filename = nomeArquivoArmazenado(file.videoUrl);
  if (!filename) return res.status(500).json({ ok: false, erro: "O caminho do vídeo armazenado é inválido." });
  const filePath = `/uploads/${filename}`;
  let currentPath;
  try { currentPath = new URL(ctx.room.state.videoUrl).pathname; }
  catch { currentPath = null; }

  if (currentPath && currentPath === filePath) {
    ctx.room.state = { videoUrl: null, playing: false, time: 0, updatedAt: Date.now() };
    io.to(ctx.room.id).emit("video:changed", estadoPublico(ctx.room));
  }

  const stillUsed = [...rooms.values()].some((room) => {
    if (room === ctx.room) return false;
    if (nomeArquivoArmazenado(room.state.videoUrl) === filename) return true;
    return room.uploads.some((uploaded) => nomeArquivoArmazenado(uploaded.videoUrl) === filename);
  });
  if (!stillUsed && !await apagarArquivoFisico(path.join(UPLOAD_DIR, filename))) {
    return res.status(500).json({ ok: false, erro: "Não consegui apagar o arquivo do disco. Feche o player que está usando o vídeo e tente novamente." });
  }
  ctx.room.uploads.splice(fileIndex, 1);
  emitirUploads(ctx.room);
  res.json({ ok: true });
});

app.post("/api/rooms/:roomId/video-uploads/:uploadId/cancel", express.json({ limit: "1kb" }), async (req, res) => {
  const ctx = autenticarUpload(req, res);
  if (!ctx) return;
  const session = ctx.room.uploadSessions.get(String(req.params.uploadId || ""));
  if (!session) return res.status(404).json({ ok: false, erro: "Envio não encontrado." });
  if (session.uploaderId !== ctx.uploader.id && ctx.uploader.id !== ctx.room.ownerId) {
    return res.status(403).json({ ok: false, erro: "Somente quem enviou ou o dono pode cancelar esse envio." });
  }
  if (session.receiving) return res.status(409).json({ ok: false, erro: "Aguarde o trecho atual terminar antes de cancelar." });
  await fs.promises.rm(session.tempPath, { force: true }).catch(() => {});
  ctx.room.uploadSessions.delete(session.uploadId);
  if (ctx.room.activeUpload?.uploadId === session.uploadId) ctx.room.activeUpload = null;
  emitirUploads(ctx.room);
  res.json({ ok: true });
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
      uploads: [],
      uploadSessions: new Map(),
      activeUpload: null,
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
      uploads: estadoUploads(room),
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
      uploads: estadoUploads(room),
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

  socket.on("video:change", ({ videoUrl, autoplay = false } = {}, ack) => {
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

    ctx.room.state = { videoUrl: parsedUrl.href, playing: !!autoplay, time: 0, updatedAt: Date.now() };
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
