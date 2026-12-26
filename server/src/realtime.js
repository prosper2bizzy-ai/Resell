// Socket.IO fan-out. Rooms: feed, admin, user:<id>, conv:<id>.
let io;

export function setIo(serverIo) {
  io = serverIo;
}

export function emit(room, event, payload) {
  if (!io) return;
  if (room) io.to(room).emit(event, payload);
  else io.emit(event, payload);
}

export function emitUser(userId, event, payload) {
  if (userId) emit(`user:${userId}`, event, payload);
}

export function emitConv(conversationId, event, payload) {
  if (conversationId) emit(`conv:${conversationId}`, event, payload);
}
