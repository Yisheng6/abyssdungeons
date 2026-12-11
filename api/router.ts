import { authRouter } from "./auth-router";
import { gameRouter } from "./routers/game-router";
import { leaderboardRouter } from "./routers/leaderboard-router";
import { accountRouter } from "./routers/account-router";
import { saveRouter } from "./routers/save-router";
import { battleRouter } from "./routers/battle-router";
import { charRouter } from "./routers/char-router";
import { chatRouter } from "./routers/chat-router";
import { weeklyRouter } from "./routers/weekly-router";
import { mailRouter } from "./routers/mail-router";
import { adminRouter } from "./routers/admin-router";
import { raidRouter } from "./routers/raid-router";
import { arenaRouter } from "./routers/arena-router";
import { createRouter, publicQuery } from "./middleware";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  account: accountRouter,
  save: saveRouter,
  battle: battleRouter,
  char: charRouter,
  game: gameRouter,
  lb: leaderboardRouter,
  chat: chatRouter,
  weekly: weeklyRouter,
  mail: mailRouter,
  admin: adminRouter,
  raid: raidRouter,
  arena: arenaRouter,
});

export type AppRouter = typeof appRouter;
