// AI chat, agent handoff, and the two-minute wait.
import { answerQuestion } from "./ai.js";
import { emit, emitConv, emitUser } from "./realtime.js";
import { readConvCookie, setConvCookie } from "./session.js";
import { getStore } from "./store/index.js";
import { AGENT_UNAVAILABLE, HttpError, cleanMultiline, cleanText, normalizeEmail } from "./util.js";

const AGENT_RE = /\b(agent|human|real person|representative|customer service|talk to (a |an |someone))\b/i;

export async function ensureConversation(req, res) {
  const store = getStore();
  if (req.user) {
    let conv = await store.latestConversationForUser(req.user.id);
    if (!conv) {
      conv = await store.createConversation({
        user_id: req.user.id,
        guest_name: req.user.name,
        guest_email: req.user.email,
      });
    }
    setConvCookie(res, conv.id);
    return conv;
  }
  const existingId = readConvCookie(req);
  if (existingId) {
    const conv = await store.getConversation(existingId);
    if (conv && !conv.user_id) return conv;
  }
  const conv = await store.createConversation({});
  setConvCookie(res, conv.id);
  return conv;
}

async function notifyAdmin() {
  const counts = await getStore().ticketCounts();
  emit("admin", "tickets", counts);
}

function snapshot(ticket) {
  if (!ticket || ticket.status === "resolved") return null;
  return ticket.status;
}

export async function supportHistory(req, res) {
  const store = getStore();
  const conv = req.user
    ? await store.latestConversationForUser(req.user.id)
    : await (async () => {
        const id = readConvCookie(req);
        return id ? store.getConversation(id) : null;
      })();
  if (!conv) return { messages: [], prompt: null, ticket: null };
  const ticket = await store.latestTicket(conv.id);
  return {
    messages: await store.listMessages(conv.id),
    prompt: conv.pending_prompt || null,
    ticket: snapshot(ticket),
  };
}

export async function handleUserMessage(req, res) {
  const text = cleanMultiline(req.body?.text, 2000);
  if (!text) throw new HttpError(400, "Write a message first.");
  const store = getStore();
  const conv = await ensureConversation(req, res);
  const ticket = await store.latestTicket(conv.id);
  if (ticket && ticket.status !== "resolved") {
    const message = await store.addMessage({ conversationId: conv.id, sender: "user", body: text });
    emit("admin", "support:message", { ticketId: ticket.id, message });
    emitConv(conv.id, "support:message", { message });
    return { messages: [message], prompt: ticket.status === "outstanding" ? "complaint" : null, ticket: ticket.status };
  }
  if (AGENT_RE.test(text) || req.body?.forceAgent) {
    const userMessage = await store.addMessage({ conversationId: conv.id, sender: "user", body: text });
    const handoff = await requestAgent(req, res, conv, text);
    return { ...handoff, messages: [userMessage, ...(handoff.messages || [])] };
  }
  const userMessage = await store.addMessage({ conversationId: conv.id, sender: "user", body: text });
  const history = await store.listMessages(conv.id);
  const ai = await answerQuestion(text, history);
  let answer = ai.answer;
  if (ai.inDocs) {
    answer = `${ai.answer}\n\nDo you still want an agent's attention on this matter?`;
  }
  const aiMessage = await store.addMessage({ conversationId: conv.id, sender: "ai", body: answer });
  const prompt = ai.inDocs ? "agent-confirm" : "request-agent";
  await store.updateConversation(conv.id, { pending_prompt: prompt });
  return { messages: [userMessage, aiMessage], prompt, ticket: null };
}

export async function requestAgent(req, res, existing, subject) {
  const store = getStore();
  const conv = existing || (await ensureConversation(req, res));
  const name = req.body?.name ? cleanText(req.body.name, 80) : conv.guest_name;
  const emailInput = req.body?.email ? String(req.body.email) : conv.guest_email;
  let email = emailInput;
  if (!req.user) {
    if (!name || !email) {
      await store.updateConversation(conv.id, { pending_prompt: "need-guest" });
      return { messages: [], prompt: "need-guest", ticket: null };
    }
    try {
      email = normalizeEmail(email);
    } catch {
      throw new HttpError(400, "Enter a valid email so an agent can reply.");
    }
    await store.updateConversation(conv.id, { guest_name: name, guest_email: email, pending_prompt: null });
    conv.guest_name = name;
    conv.guest_email = email;
  }
  const settings = await store.getSettings();
  const wait = Math.min(900, Math.max(15, Number(settings.agent_wait_seconds) || 120));
  const online = !!settings.admin_online;
  const ticket = await store.createTicket({
    conversation_id: conv.id,
    user_id: conv.user_id || req.user?.id || null,
    guest_name: conv.guest_name || req.user?.name || name,
    guest_email: conv.guest_email || req.user?.email || email,
    subject: cleanText(subject || req.body?.text || "Agent request", 140) || "Agent request",
    status: "live",
    live_until: new Date(Date.now() + (online ? wait * 1000 : 0)).toISOString(),
  });
  await store.updateConversation(conv.id, { pending_prompt: null });
  await notifyAdmin();
  if (!online) {
    const message = await store.addMessage({
      conversationId: conv.id,
      sender: "system",
      body: AGENT_UNAVAILABLE,
    });
    await store.updateTicket(ticket.id, { status: "outstanding" });
    await notifyAdmin();
    return { messages: [message], prompt: "complaint", ticket: "outstanding" };
  }
  const message = await store.addMessage({
    conversationId: conv.id,
    sender: "system",
    body: "You're in the queue. An agent will join this chat if one is free.",
  });
  return { messages: [message], prompt: null, ticket: "live", waitSeconds: wait };
}

export async function chooseAgent(req, res) {
  const accept = req.body?.accept === true || req.body?.accept === "yes";
  const store = getStore();
  const conv = await ensureConversation(req, res);
  if (!accept) {
    const message = await store.addMessage({
      conversationId: conv.id,
      sender: "ai",
      body: "Okay. We'll leave it there. Message us again any time.",
    });
    await store.updateConversation(conv.id, { pending_prompt: null });
    return { messages: [message], prompt: null, ticket: null };
  }
  return requestAgent(req, res, conv, "Follow-up for an agent");
}

export async function adminReply(ticketId, body, adminUser) {
  const store = getStore();
  const ticket = await store.getTicket(ticketId);
  if (!ticket) throw new HttpError(404, "That ticket is gone.");
  const text = cleanMultiline(body, 4000);
  if (!text) throw new HttpError(400, "Write a reply first.");
  const message = await store.addMessage({ conversationId: ticket.conversation_id, sender: "admin", body: text });
  const updated = await store.updateTicket(ticketId, { admin_replied: true });
  if (ticket.user_id) {
    const note = await store.addNotification({
      user_id: ticket.user_id,
      type: "support",
      title: "Support replied",
      body: text.slice(0, 180),
      link: "/dashboard",
    });
    emitUser(ticket.user_id, "notification", note);
    emitUser(ticket.user_id, "support:message", { message });
  }
  emitConv(ticket.conversation_id, "support:message", { message });
  emit("admin", "support:message", { ticketId, message, admin: adminUser?.id });
  return { ticket: updated, message };
}

export async function setTicketStatus(ticketId, status) {
  if (!["live", "outstanding", "resolved"].includes(status)) {
    throw new HttpError(400, "Unknown ticket status.");
  }
  const store = getStore();
  const ticket = await store.updateTicket(ticketId, { status });
  if (!ticket) throw new HttpError(404, "That ticket is gone.");
  if (status === "resolved") {
    await store.addMessage({
      conversationId: ticket.conversation_id,
      sender: "system",
      body: "This request was marked resolved.",
    });
  }
  await notifyAdmin();
  if (ticket.user_id) emitUser(ticket.user_id, "support:status", { status });
  return ticket;
}

export async function sweepLiveTickets() {
  const store = getStore();
  const due = await store.dueLiveTickets(new Date());
  for (const ticket of due) {
    await store.updateTicket(ticket.id, { status: "outstanding" });
    const message = await store.addMessage({
      conversationId: ticket.conversation_id,
      sender: "system",
      body: AGENT_UNAVAILABLE,
    });
    if (ticket.user_id) emitUser(ticket.user_id, "support:message", { message });
    emitConv(ticket.conversation_id, "support:message", { message });
    await notifyAdmin();
  }
}
