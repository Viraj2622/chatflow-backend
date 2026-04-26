/**
 * ChatFlow — Real-Time Chat Server
 * Stack: Node.js + Express + Socket.io
 * Features: DMs, Rooms, Typing, Online Status, Media (base64)
 */

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { v4: uuidv4 } = require("uuid");

// ─── App Setup ────────────────────────────────────────────────────────────────
const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
origin: ["http://localhost:3000", "https://chatflow-frontend-m3ngamkjl-viraj2622s-projects.vercel.app"],    methods: ["GET", "POST"],
    credentials: true,
  },
  maxHttpBufferSize: 15e6, // 15 MB for media
});

app.use(cors({ origin: ["http://localhost:3000", "http://127.0.0.1:3000"], credentials: true }));
app.use(express.json({ limit: "15mb" }));

// ─── In-Memory State ──────────────────────────────────────────────────────────

/** socketId → User */
const users = new Map();

/** roomId → { id, name, description, icon, messages[], members: Set<userId> } */
const rooms = new Map([
  [
    "general",
    {
      id: "general",
      name: "General",
      description: "Welcome to ChatFlow! Say hello 👋",
      icon: "🌐",
      messages: [],
      members: new Set(),
    },
  ],
  [
    "random",
    {
      id: "random",
      name: "Random",
      description: "Off-topic chatter, memes, fun stuff",
      icon: "🎲",
      messages: [],
      members: new Set(),
    },
  ],
  [
    "tech",
    {
      id: "tech",
      name: "Tech Talk",
      description: "Programming, tools, and everything nerdy",
      icon: "💻",
      messages: [],
      members: new Set(),
    },
  ],
  [
    "design",
    {
      id: "design",
      name: "Design",
      description: "UI/UX, typography, aesthetics",
      icon: "🎨",
      messages: [],
      members: new Set(),
    },
  ],
]);

/** dmKey → Message[] */
const dmHistory = new Map();

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Generate consistent DM key from two user IDs */
const dmKey = (a, b) => [a, b].sort().join("__");

/** Find socket entry by userId */
const findSocketByUserId = (userId) =>
  [...users.entries()].find(([, u]) => u.id === userId);

/** Return safe user data (no internal fields) */
const safeUser = (u) => ({
  id: u.id,
  username: u.username,
  avatar: u.avatar,
  online: u.online,
  lastSeen: u.lastSeen,
  joinedAt: u.joinedAt,
});

/** Build a message object */
const buildMessage = ({ senderId, senderName, avatar, content, type, roomId, receiverId }) => ({
  id: uuidv4(),
  senderId,
  senderName,
  avatar,
  content,
  type: type || "text", // text | image | video
  roomId: roomId || null,
  receiverId: receiverId || null,
  timestamp: new Date().toISOString(),
  reactions: {},
});

/** Avatar color palette */
const AVATAR_COLORS = [
  "#FF6B6B", "#FF8E53", "#FFC048", "#4ECDC4",
  "#45B7D1", "#6C63FF", "#A78BFA", "#34D399",
  "#F472B6", "#60A5FA", "#FB923C", "#A3E635",
];

// ─── Socket.io ────────────────────────────────────────────────────────────────

io.on("connection", (socket) => {
  console.log(`[connect] ${socket.id}`);

  // ────────────────────────────────────────────────────────────────────────────
  // USER JOIN
  // ────────────────────────────────────────────────────────────────────────────
  socket.on("user:join", ({ username }) => {
    if (!username?.trim()) return;

    const userId = uuidv4();
    const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const initials = username
      .trim()
      .split(" ")
      .map((w) => w[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);

    const user = {
      id: userId,
      socketId: socket.id,
      username: username.trim(),
      avatar: { initials, color },
      online: true,
      lastSeen: new Date().toISOString(),
      joinedAt: new Date().toISOString(),
    };

    users.set(socket.id, user);
    socket.userId = userId;

    // ── Send initial payload to registrant ──
    socket.emit("user:registered", {
      currentUser: safeUser(user),
      users: [...users.values()]
        .filter((u) => u.id !== userId)
        .map(safeUser),
      rooms: [...rooms.values()].map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        icon: r.icon,
        memberCount: r.members.size,
      })),
    });

    // ── Notify others ──
    socket.broadcast.emit("user:joined", { user: safeUser(user) });

    console.log(`[join] ${username} (${userId})`);
  });

  // ────────────────────────────────────────────────────────────────────────────
  // DIRECT MESSAGES
  // ────────────────────────────────────────────────────────────────────────────
  socket.on("dm:send", ({ receiverId, content, type }) => {
    const sender = users.get(socket.id);
    if (!sender || !receiverId || !content) return;

    const msg = buildMessage({
      senderId: sender.id,
      senderName: sender.username,
      avatar: sender.avatar,
      content,
      type,
      receiverId,
    });

    // Persist
    const key = dmKey(sender.id, receiverId);
    if (!dmHistory.has(key)) dmHistory.set(key, []);
    dmHistory.get(key).push(msg);

    // Deliver to receiver
    const receiverEntry = findSocketByUserId(receiverId);
    if (receiverEntry) {
      io.to(receiverEntry[0]).emit("dm:message", msg);
    }

    // Echo to sender
    socket.emit("dm:message", msg);
  });

  socket.on("dm:history:request", ({ peerId }) => {
    const sender = users.get(socket.id);
    if (!sender) return;
    const key = dmKey(sender.id, peerId);
    socket.emit("dm:history:response", {
      peerId,
      messages: dmHistory.get(key) || [],
    });
  });

  // ────────────────────────────────────────────────────────────────────────────
  // ROOMS
  // ────────────────────────────────────────────────────────────────────────────
  socket.on("room:join", ({ roomId }) => {
    const user = users.get(socket.id);
    const room = rooms.get(roomId);
    if (!user || !room) return;

    socket.join(roomId);
    room.members.add(user.id);

    // History
    socket.emit("room:history", { roomId, messages: room.messages });

    // System message
    const sysMsg = buildMessage({
      senderId: "system",
      senderName: "System",
      avatar: { initials: "SY", color: "#8696A0" },
      content: `${user.username} joined the room`,
      type: "system",
      roomId,
    });
    room.messages.push(sysMsg);
    socket.to(roomId).emit("room:message", sysMsg);

    // Update member count
    io.emit("room:memberCount", { roomId, count: room.members.size });
  });

  socket.on("room:leave", ({ roomId }) => {
    const user = users.get(socket.id);
    const room = rooms.get(roomId);
    if (!user || !room) return;

    socket.leave(roomId);
    room.members.delete(user.id);
    io.emit("room:memberCount", { roomId, count: room.members.size });
  });

  socket.on("room:send", ({ roomId, content, type }) => {
    const sender = users.get(socket.id);
    const room = rooms.get(roomId);
    if (!sender || !room || !content) return;

    const msg = buildMessage({
      senderId: sender.id,
      senderName: sender.username,
      avatar: sender.avatar,
      content,
      type,
      roomId,
    });

    room.messages.push(msg);
    // Keep only last 200 messages per room
    if (room.messages.length > 200) room.messages.shift();

    io.to(roomId).emit("room:message", msg);
  });

  // ────────────────────────────────────────────────────────────────────────────
  // TYPING
  // ────────────────────────────────────────────────────────────────────────────
  socket.on("typing:start", ({ targetId, isRoom }) => {
    const user = users.get(socket.id);
    if (!user) return;

    const payload = { userId: user.id, username: user.username, targetId };

    if (isRoom) {
      socket.to(targetId).emit("typing:start", payload);
    } else {
      const rec = findSocketByUserId(targetId);
      if (rec) io.to(rec[0]).emit("typing:start", payload);
    }
  });

  socket.on("typing:stop", ({ targetId, isRoom }) => {
    const user = users.get(socket.id);
    if (!user) return;

    const payload = { userId: user.id, targetId };

    if (isRoom) {
      socket.to(targetId).emit("typing:stop", payload);
    } else {
      const rec = findSocketByUserId(targetId);
      if (rec) io.to(rec[0]).emit("typing:stop", payload);
    }
  });

  // ────────────────────────────────────────────────────────────────────────────
  // REACTIONS
  // ────────────────────────────────────────────────────────────────────────────
  socket.on("message:react", ({ messageId, emoji, roomId, peerId }) => {
    const user = users.get(socket.id);
    if (!user) return;

    const payload = { messageId, emoji, userId: user.id };

    if (roomId) {
      io.to(roomId).emit("message:reacted", payload);
    } else if (peerId) {
      socket.emit("message:reacted", payload);
      const rec = findSocketByUserId(peerId);
      if (rec) io.to(rec[0]).emit("message:reacted", payload);
    }
  });

  // ────────────────────────────────────────────────────────────────────────────
  // DISCONNECT
  // ────────────────────────────────────────────────────────────────────────────
  socket.on("disconnect", () => {
    const user = users.get(socket.id);
    if (!user) return;

    user.online = false;
    user.lastSeen = new Date().toISOString();

    io.emit("user:offline", { userId: user.id, lastSeen: user.lastSeen });

    // Leave rooms
    rooms.forEach((room) => {
      if (room.members.delete(user.id)) {
        io.emit("room:memberCount", { roomId: room.id, count: room.members.size });
      }
    });

    users.delete(socket.id);
    console.log(`[disconnect] ${user.username}`);
  });
});

// ─── REST ─────────────────────────────────────────────────────────────────────
app.get("/", (_, res) => res.json({ app: "ChatFlow", status: "running" }));
app.get("/health", (_, res) =>
  res.json({ status: "ok", users: users.size, rooms: rooms.size })
);

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`\n🚀 ChatFlow server running at http://localhost:${PORT}\n`);
});
