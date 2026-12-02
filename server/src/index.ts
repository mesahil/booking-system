import express, { type NextFunction, type Request, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { api } from "./api.js";
import { pages, sendPage } from "./pages.js";
import { startListening } from "./events.js";
import { sendDueReminders } from "./reminders.js";
import { flushPendingMessages } from "./sms.js";

const app = express();
const deskDir = fileURLToPath(new URL("../../web/dist", import.meta.url));

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use("/api", api);
app.use("/desk", express.static(deskDir));
app.get(/^\/desk(?:\/.*)?$/, (_req, res) => {
  res.sendFile(path.join(deskDir, "index.html"));
});
app.use(pages);

app.use((_req, res) => {
  sendPage(
    res,
    "Page not found",
    `<div class="card"><a class="back" href="/">← All clinics</a><h1>Page not found</h1><p class="muted">The page you requested does not exist.</p></div>`,
    404,
  );
});

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof SyntaxError && "body" in err) {
    res.status(400).json({ error: "Invalid JSON payload" });
    return;
  }
  console.error("Unhandled request error:", err);
  if (req.path.startsWith("/api")) {
    res.status(500).json({ error: "Internal server error" });
    return;
  }
  sendPage(
    res,
    "Something went wrong",
    `<div class="card"><a class="back" href="/">← All clinics</a><h1>Something went wrong</h1><p class="muted">Please try again in a moment.</p></div>`,
    500,
  );
});

await startListening();
flushPendingMessages().catch((err) => console.error("Initial SMS flush error:", err));

setInterval(() => sendDueReminders().catch((err) => console.error("Reminder check error:", err)), 60_000);
setInterval(() => flushPendingMessages().catch((err) => console.error("SMS flush error:", err)), 5_000);

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`Listening on http://localhost:${port}`));
