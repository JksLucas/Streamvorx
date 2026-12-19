// Teste de integração: npm test
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { io } = require("socket.io-client");

const port = 3197;
const baseUrl = `http://127.0.0.1:${port}`;
const serverProcess = spawn(process.execPath, ["server.js"], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(port) },
  stdio: "ignore",
});

function connect() {
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl, { reconnection: false, timeout: 3000 });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function emitAck(socket, event, data) {
  return new Promise((resolve, reject) => {
    socket.timeout(5000).emit(event, data, (timeoutError, result) => {
      if (timeoutError) reject(new Error(`${event} acknowledgment timeout`));
      else resolve(result);
    });
  });
}

function waitFor(socket, event, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function waitForServer() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Backend did not start");
}

async function main() {
  let owner;
  let participant;
  let otherOwner;
  let uploadedPath;
  let moderatorUploadedPath;
  try {
    await waitForServer();
    const browserSocketClient = await fetch(`${baseUrl}/socket.io/socket.io.js`);
    if (!browserSocketClient.ok || !(await browserSocketClient.text()).includes("socket.io")) {
      throw new Error("Socket.IO browser client is not being served");
    }
    const home = await fetch(`${baseUrl}/`);
    if (!home.ok || !(await home.text()).includes("inicio/index.html")) {
      throw new Error("Static frontend is not being served");
    }
    for (const page of ["inicio", "sobre", "salas", "sala"]) {
      const pageResponse = await fetch(`${baseUrl}/${page}/index.html`);
      if (!pageResponse.ok) throw new Error(`Frontend page ${page} is missing`);
    }

    owner = await connect();
    const tooLongPassword = await emitAck(owner, "room:create", { name: "Owner", password: "12345678901" });
    if (tooLongPassword.ok) throw new Error("Room creation accepted a password longer than ten characters");
    const created = await emitAck(owner, "room:create", { name: "Owner", password: "secret-123" });
    if (!created.ok || created.role !== "owner") throw new Error("Room creation failed");
    if (!/^[A-Z]{3}[2-9][A-Z]$/.test(created.roomId)) throw new Error("Room code does not match the expected pattern");

    owner.disconnect();
    owner = await connect();
    const ownerSession = await emitAck(owner, "room:join", {
      roomId: created.roomId,
      name: "Owner",
      token: created.token,
    });
    if (!ownerSession.ok || ownerSession.role !== "owner") throw new Error("Owner session did not survive page navigation");

    participant = await connect();
    const noPassword = await emitAck(participant, "room:join", { roomId: created.roomId, name: "Viewer" });
    if (noPassword.ok) throw new Error("Protected room accepted a join without its password");
    const wrongPassword = await emitAck(participant, "room:join", { roomId: created.roomId, name: "Viewer", password: "wrong" });
    if (wrongPassword.ok) throw new Error("Protected room accepted an incorrect password");
    const tooLongJoinPassword = await emitAck(participant, "room:join", { roomId: created.roomId, name: "Viewer", password: "12345678901" });
    if (tooLongJoinPassword.ok) throw new Error("Room join accepted a password longer than ten characters");
    const joined = await emitAck(participant, "room:join", { roomId: created.roomId, name: "Viewer", password: "secret-123" });
    if (!joined.ok || joined.role !== "participant") throw new Error("Room join failed");

    otherOwner = await connect();
    const otherRoom = await emitAck(otherOwner, "room:create", { name: "Other room owner" });
    if (!otherRoom.ok) throw new Error("Could not create the second room");
    const roomMessage = waitFor(participant, "chat:message");
    let messageReachedOtherRoom = false;
    const otherRoomListener = () => { messageReachedOtherRoom = true; };
    otherOwner.once("chat:message", otherRoomListener);
    owner.emit("chat:send", { text: "Mensagem da primeira sala" });
    const receivedMessage = await roomMessage;
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (receivedMessage.text !== "Mensagem da primeira sala" || messageReachedOtherRoom) {
      throw new Error("Chat was not isolated by room");
    }

    const forbiddenPromotion = await emitAck(participant, "room:role:set", {
      userId: joined.userId,
      role: "moderator",
    });
    if (forbiddenPromotion.ok) throw new Error("A participant changed their own role");

    const forbiddenVideoChange = await emitAck(participant, "video:change", {
      videoUrl: "https://example.com/video.mp4",
    });
    if (forbiddenVideoChange.ok) throw new Error("A participant changed the room video");

    const forbiddenSettingsChange = await emitAck(participant, "room:settings", {
      everyoneCanControl: true,
    });
    if (forbiddenSettingsChange.ok) throw new Error("A participant changed room settings");

    const promotion = await emitAck(owner, "room:role:set", {
      userId: joined.userId,
      role: "moderator",
    });
    if (!promotion.ok) throw new Error("Owner promotion failed");

    const moderatorCannotManageRoles = await emitAck(participant, "room:role:set", {
      userId: joined.userId,
      role: "participant",
    });
    if (moderatorCannotManageRoles.ok) throw new Error("Moderator changed participant roles");

    const moderatorVideoChange = await emitAck(participant, "video:change", {
      videoUrl: "https://example.com/video.mp4",
    });
    if (!moderatorVideoChange.ok) throw new Error("Moderator video link was rejected");

    const moderatorUpload = await fetch(`${baseUrl}/api/rooms/${created.roomId}/video-upload`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", "X-Room-Token": joined.token },
      body: Buffer.from("test-mod"),
    });
    const moderatorUploadResult = await moderatorUpload.json();
    if (!moderatorUpload.ok || !moderatorUploadResult.ok) throw new Error("Moderator upload was rejected");
    moderatorUploadedPath = path.join(__dirname, moderatorUploadResult.videoUrl.replace(/^\/uploads\//, "uploads/"));

    const moderatorSync = waitFor(owner, "player:sync");
    participant.emit("player:play", { time: 8 });
    const moderatorState = await moderatorSync;
    if (!moderatorState.playing || moderatorState.time < 8) throw new Error("Moderator player controls were denied");

    const playerSync = waitFor(participant, "player:sync");
    owner.emit("player:play", { time: 12 });
    const syncedState = await playerSync;
    if (!syncedState.playing || syncedState.time < 12) throw new Error("Player state did not sync");

    const demotion = await emitAck(owner, "room:role:set", {
      userId: joined.userId,
      role: "participant",
    });
    if (!demotion.ok) throw new Error("Owner demotion failed");

    const deniedEvent = waitFor(participant, "erro");
    participant.emit("player:pause", { time: 12 });
    const denied = await deniedEvent;
    if (denied.msg !== "Sem permissão") throw new Error("Participant player controls were not blocked");

    const deniedUpload = await fetch(`${baseUrl}/api/rooms/${created.roomId}/video-upload`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", "X-Room-Token": joined.token },
      body: Buffer.from("test"),
    });
    if (deniedUpload.status !== 403) throw new Error("Non-owner uploaded a video");

    const ownerUpload = await fetch(`${baseUrl}/api/rooms/${created.roomId}/video-upload`, {
      method: "POST",
      headers: { "Content-Type": "video/mp4", "X-Room-Token": created.token },
      body: Buffer.from("test"),
    });
    const uploadResult = await ownerUpload.json();
    if (!ownerUpload.ok || !uploadResult.ok) throw new Error("Owner upload failed");
    uploadedPath = path.join(__dirname, uploadResult.videoUrl.replace(/^\/uploads\//, "uploads/"));
    const uploadedVideo = await fetch(`${baseUrl}${uploadResult.videoUrl}`);
    if (!uploadedVideo.ok || Buffer.from(await uploadedVideo.arrayBuffer()).toString() !== "test") {
      throw new Error("Uploaded video is not being served");
    }

    const closeNotice = waitFor(participant, "room:closed");
    owner.emit("room:close");
    await closeNotice;
    console.log("Integration checks passed: frontend pages, room codes and passwords, room-scoped chat, hierarchy, player sync, and owner/moderator video controls and upload.");
  } finally {
    owner?.disconnect();
    participant?.disconnect();
    otherOwner?.disconnect();
    serverProcess.kill();
    if (uploadedPath) await fs.rm(uploadedPath, { force: true }).catch(() => {});
    if (moderatorUploadedPath) await fs.rm(moderatorUploadedPath, { force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
