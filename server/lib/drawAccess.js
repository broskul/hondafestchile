const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");

const type = "draw_view";
const lifetime = 30 * 24 * 60 * 60 * 1000;
const normalizedEmail = (email) => String(email || "").trim().toLowerCase();
const digest = (token) => createHash("sha256").update(token).digest();

function createDrawAccess(user, now = Date.now()) {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    session: {
      id: `session_${randomUUID()}`,
      type,
      userId: user.id,
      token: digest(token).toString("hex"),
      email: normalizedEmail(user.email),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + lifetime).toISOString()
    }
  };
}

function drawAccessUser(state, token, now = Date.now()) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const hashed = digest(token);
  const session = state.sessions.find((entry) =>
    entry.type === type && Date.parse(entry.expiresAt) > now &&
    /^[a-f0-9]{64}$/.test(entry.token) && timingSafeEqual(hashed, Buffer.from(entry.token, "hex"))
  );
  if (!session) return null;
  return state.users.find((user) => user.id === session.userId && normalizedEmail(user.email) === session.email) || null;
}

module.exports = { createDrawAccess, drawAccessUser };
