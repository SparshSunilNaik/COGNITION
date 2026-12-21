# Troubleshooting

| Symptom | Fix |
| --- | --- |
| “COGNITION is locked.” | Sign-in links are single-use. Run `node apps/server/src/main.ts open` (server running) or `npm start`, or reopen the app. |
| “That sign-in link has expired or was already used.” | Same as above — links last 5 minutes and work once. |
| “COGNITION’s local service isn’t responding.” | Start it: `npm start` (or open the app). Check `~/Library/Application Support/COGNITION/logs/server.log` when using the app. |
| “Port 7099 is in use by another program.” | `COGNITION_PORT=7100 npm start`. |
| “Another COGNITION process … holds the lock” | A previous instance is stuck; quit it (`pkill -f apps/server/src/main.ts` or Activity Monitor), then start again. |
| “No model connected” / “Ollama isn’t running” | Open the Ollama app (or `ollama serve`), then *Check again* in the model menu. |
| Responses are slow | Small *reasoning* models think before answering — the trace shows the live reasoning-token count. Lower *Context tokens* or use a non-reasoning model for speed. |
| “Semantic search unavailable … using lexical search” | Install the embedding model: `ollama pull nomic-embed-text`. Lexical search keeps working meanwhile. |
| Voice button says speech-to-text isn’t set up | See `docs/USER_GUIDE.md#voice`. COGNITION never sends audio anywhere except a local whisper.cpp server you configure. |
| The app says Node.js is required | Install Node ≥ 24 (`brew install node`). Set `COGNITION_NODE=/path/to/node` for unusual locations. |
| Database schema “newer than this build” | You opened data from a newer COGNITION with an older build. Upgrade, or restore a backup. |
