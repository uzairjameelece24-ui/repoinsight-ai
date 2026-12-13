---
title: RepoInsight AI
emoji: 🔍
colorFrom: yellow
colorTo: purple
sdk: docker
app_port: 7860
---

# RepoInsight AI

**Live App:** https://repoinsight-ai-n1lw.vercel.app  
**Live API:** https://uzairjameelece24-ui--repoinsight-ai-fastapi-app.modal.run/health

![RepoInsight AI Screenshot](docs/screenshot.jpg)

RepoInsight AI is a Retrieval-Augmented Generation (RAG) platform that lets you ask natural-language questions about any public GitHub repository and get grounded answers with exact file and line-level citations.

## Features

- **Instant Demo (`pallets/flask`)**: Pre-indexed at startup so you can query a real codebase immediately with zero wait time.
- **Language-Aware Code Chunking**: Uses LangChain text splitters across Python, JS/TS, Java, Go, C/C++, Rust, Ruby, and more while tracking exact `line_start`–`line_end` spans.
- **Line-Level GitHub Citations**: Every answer includes clickable citation chips (`file_path:start-end`) linking directly to the exact lines on GitHub, plus inline snippet previews.
- **Production Hardening**: Enforces a 50 MB repository size limit, per-IP query rate limiting (10 req/min), CORS protection, and `/health` readiness monitoring.
- **Modern Next.js Frontend**: Warm editorial UI built with Next.js (App Router), TypeScript, Tailwind CSS, and syntax-highlighted Markdown.

## Tech Stack

- **Frontend**: Next.js (App Router), TypeScript, Tailwind CSS, `react-markdown`, `rehype-highlight`
- **Backend**: FastAPI, Python 3.11, Uvicorn, Pydantic
- **RAG & AI**: LangChain Text Splitters, SentenceTransformers (`all-MiniLM-L6-v2`), ChromaDB, Groq (`qwen/qwen3.8-27b`)
- **Deployment**: Hugging Face Spaces (Docker SDK) + Vercel

## Local Setup

### 1. Backend

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Add your GROQ_API_KEY to .env
python main.py
```

The FastAPI server starts on `http://localhost:8000` (or `PORT=7860` in Docker).

### 2. Frontend

```bash
cd frontend
npm install
cp .env.example .env.local
# Ensure NEXT_PUBLIC_API_URL=http://localhost:8000
npm run dev
```

Open `http://localhost:3000` in your browser.

## API Endpoints

- `GET /health` — Service health, vector count, and demo readiness
- `GET /api/demo` — Pre-indexed demo repo metadata and sample questions
- `POST /api/index` — Start async indexing (`cloning → chunking → embedding → ready`)
- `GET /api/index/status/{job_id}` — Poll async indexing progress
- `POST /api/ingest` — Synchronous repository ingestion
- `POST /api/query` — Query an indexed repository (rate-limited: 10 req/min/IP)
- `DELETE /api/repo/{repo_id}` — Delete indexed vectors and cloned workspace

## License

MIT
