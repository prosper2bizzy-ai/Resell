// Publishes scheduled posts, expires old ones, and closes unanswered live chats.
import { announcePost } from "./notify.js";
import { getStore } from "./store/index.js";
import { sweepLiveTickets } from "./support.js";

export function startJobs() {
  const tick = async () => {
    try {
      const store = getStore();
      const posts = await store.publishDue(new Date());
      for (const post of posts) await announcePost(post);
      await store.expireDue(new Date());
      await sweepLiveTickets();
    } catch (err) {
      console.error("[jobs]", err?.message || err);
    }
  };
  setInterval(tick, 5000).unref?.();
  tick();
}
