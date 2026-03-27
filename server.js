const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const ADMIN_PASSWORD = "Mateusz2701_MatixF2";
const OWNER_NAME = "MatixF2";
const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

const publicDir = path.join(__dirname, "public");
app.use(express.static(publicDir));

const messageHistory = [];
let nextMessageId = 1;

const bannedUsers = new Map();
const mutedUsers = new Map();

const normalize = (value) => (value || "").trim().toLowerCase();

const purgeExpired = (map) => {
  const now = Date.now();
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) {
      map.delete(key);
    }
  }
};

const setRestriction = (map, nickname, seconds) => {
  const normalized = normalize(nickname);
  if (normalized === normalize(OWNER_NAME) || !Number.isFinite(seconds) || seconds <= 0) {
    return false;
  }
  map.set(normalized, {
    displayName: nickname,
    expiresAt: Date.now() + Math.floor(seconds) * 1000,
  });
  purgeExpired(map);
  return true;
};

const secondsRemaining = (expiry) => Math.ceil(Math.max(0, expiry - Date.now()) / 1000);

const addMessage = (name, text, options = {}) => {
  const message = {
    id: nextMessageId++,
    name,
    text,
    isSystem: options.isSystem || false,
    isOwner: !options.isSystem && normalize(name) === normalize(OWNER_NAME),
  };
  messageHistory.push(message);
  if (messageHistory.length > 200) {
    messageHistory.shift();
  }
  return message;
};

const applyRestrictionsIfNeeded = () => {
  purgeExpired(bannedUsers);
  purgeExpired(mutedUsers);
};

const handleSendMessage = (socket, payload) => {
  const nickname = (payload?.nickname || "Gość").trim();
  const text = (payload?.text || "").trim();
  if (!text) return;

  applyRestrictionsIfNeeded();
  const normalized = normalize(nickname);

  const banEntry = bannedUsers.get(normalized);
  if (banEntry) {
    socket.emit("restrictionNotice", {
      type: "ban",
      message: `Jesteś zbanowany przez kolejne ${secondsRemaining(banEntry.expiresAt)} s.`,
    });
    return;
  }

  const muteEntry = mutedUsers.get(normalized);
  if (muteEntry) {
    socket.emit("restrictionNotice", {
      type: "mute",
      message: `Jesteś wyciszony przez kolejne ${secondsRemaining(muteEntry.expiresAt)} s.`,
    });
    return;
  }

  const message = addMessage(nickname, text);
  io.emit("message", message);
};

const restrictionPayload = (map) => {
  purgeExpired(map);
  return Array.from(map.entries()).map(([key, value]) => ({
    key,
    displayName: value.displayName,
    expiresAt: value.expiresAt,
  }));
};

const broadcastRestrictions = () => {
  io.emit("restrictions", {
    banned: restrictionPayload(bannedUsers),
    muted: restrictionPayload(mutedUsers),
  });
};

const currentRestrictions = () => ({
  banned: restrictionPayload(bannedUsers),
  muted: restrictionPayload(mutedUsers),
});

const handleRestrictionChange = (socket, payload, map, seconds, eventLabel) => {
  if (payload?.password !== ADMIN_PASSWORD) {
    socket.emit("restrictionNotice", { message: "Błędne hasło administratora." });
    return;
  }
  const nickname = (payload?.nickname || "").trim();
  if (!nickname) return;
  const duration = Math.floor(seconds);
  const success = setRestriction(map, nickname, duration);
  if (!success) {
    socket.emit("restrictionNotice", { message: `Nie można wykonać akcji na ${nickname}.` });
    return;
  }
  const system = addMessage("System", `Użytkownik ${nickname} został ${eventLabel} na ${duration} s.`, {
    isSystem: true,
  });
  io.emit("message", system);
  broadcastRestrictions();
};

const handleLiftRestriction = (socket, payload, map, label) => {
  if (payload?.password !== ADMIN_PASSWORD) {
    socket.emit("restrictionNotice", { message: "Błędne hasło administratora." });
    return;
  }
  const nickname = (payload?.nickname || "").trim();
  if (!nickname) return;
  const normalized = normalize(nickname);
  if (!map.has(normalized)) {
    socket.emit("restrictionNotice", { message: `Użytkownik ${nickname} nie jest ${label}.` });
    return;
  }
  map.delete(normalized);
  const system = addMessage("System", `Użytkownik ${nickname} został ${label}.`, { isSystem: true });
  io.emit("message", system);
  broadcastRestrictions();
};

const handleDeleteMessage = (socket, payload) => {
  if (payload?.password !== ADMIN_PASSWORD) {
    socket.emit("restrictionNotice", { message: "Błędne hasło administratora." });
    return;
  }
  const messageId = Number(payload?.id);
  if (!Number.isFinite(messageId)) return;
  const index = messageHistory.findIndex((message) => message.id === messageId);
  if (index === -1) return;
  messageHistory.splice(index, 1);
  io.emit("messageDeleted", messageId);
};

io.on("connection", (socket) => {
  socket.emit("messageHistory", messageHistory);
  socket.emit("restrictions", currentRestrictions());

  socket.on("sendMessage", (payload) => handleSendMessage(socket, payload));
  socket.on("banUser", (payload) =>
    handleRestrictionChange(socket, payload, bannedUsers, Number(payload?.seconds), "zbanowany"),
  );
  socket.on("muteUser", (payload) =>
    handleRestrictionChange(socket, payload, mutedUsers, Number(payload?.seconds), "wyciszony"),
  );
  socket.on("unbanUser", (payload) => handleLiftRestriction(socket, payload, bannedUsers, "odbanowany"));
  socket.on("unmuteUser", (payload) => handleLiftRestriction(socket, payload, mutedUsers, "odciszony"));
  socket.on("deleteMessage", (payload) => handleDeleteMessage(socket, payload));
});

server.listen(PORT, () => {
  console.log(`Chat server running on http://localhost:${PORT}`);
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `Port ${PORT} is already in use. Stop the conflicting process or set PORT to another value (e.g. PORT=4000 npm start).`,
    );
  } else {
    console.error("Socket server error:", err);
  }
  process.exit(1);
});
