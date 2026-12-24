// Next.js calls this once at start-up. The worker itself lives in worker.ts and is loaded only on the server (not the edge runtime).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startWorker } = await import("./worker");
    await startWorker();
  }
}
