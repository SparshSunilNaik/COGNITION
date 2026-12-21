# Model providers

COGNITION is model-agnostic. Providers implement one contract (`apps/server/src/providers/types.ts`): health, model discovery, streamed chat with cancellation and timeouts, optional embeddings, and structured errors. **Only loopback endpoints are accepted** (`127.0.0.1`, `localhost`, `::1`); no API keys are stored or sent, and nothing is ever downloaded automatically.

## Ollama (default)
- Endpoint: `http://127.0.0.1:11434` (Architect → Models).
- Discovery: `/api/tags` + `/api/show` (context length, capabilities, quantisation, size, digest).
- Chat: `/api/chat` streaming; `num_ctx` is set from *Context tokens* in settings; `seed`/`temperature` honoured.
- Reasoning models (e.g. `qwen3`): reasoning text arrives in a separate `thinking` field. COGNITION counts those tokens to show a truthful “Reasoning — N tokens” state but **never displays or stores the reasoning text**. COGNITION deliberately does **not** send `think:false`: on Ollama 0.40.25 with `qwen3:4b` that flag makes reasoning leak into the answer text (verified during development). A defensive filter also strips any leaked `<think>…</think>` text.
- Embeddings: `/api/embed` with `nomic-embed-text` (the `search_query:`/`search_document:` prefixes are applied automatically).
- Install a model yourself: `ollama pull qwen3:4b` (2.5 GB) and `ollama pull nomic-embed-text` (274 MB).

## OpenAI-compatible local servers
Anything that serves `/v1/models` and `/v1/chat/completions` on loopback: **MLX** (`mlx_lm.server --model <repo> --port 8080`), **LM Studio** (`:1234`), llama.cpp `llama-server`, vLLM. Presets for MLX and LM Studio exist but are disabled until you enable them. Streaming deltas, `reasoning_content`, usage (when reported — otherwise estimated and marked as such) and `/v1/embeddings` are supported.

## Fixture provider (tests only)
`COGNITION_ENABLE_FIXTURE=1` registers a deterministic *fixture* provider. It is **not a language model**: it answers by reading the assembled context (tool results, then retrieved memories) so the pipeline can be verified reproducibly. The interface labels it “Test fixture — not a real model”, and laboratory runs made with it are bannered as fixture runs.

## Choosing a model
Per conversation: the model menu in the composer. Defaults: Architect → Models. Switching models mid-conversation is supported; each assistant turn records the model that produced it (shown in the instrument margin).

## Errors you may see
| Message | Meaning |
| --- | --- |
| “Ollama isn’t reachable…” | the provider isn’t running — open the Ollama app or run `ollama serve` |
| “The model … isn’t installed…” | pull it, or pick another model |
| “…stopped responding before the deadline” | first token took > 180 s or a stall > 90 s; large models may still be loading |
| “…took longer than the 240 s limit” | the cycle deadline (Architect → Settings → Budgets) |
