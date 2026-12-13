"""
main.py — FastAPI application initialisation, middleware, and routing entrypoint.

Endpoints
---------
GET    /health                  Health check and demo readiness metadata.
GET    /api/demo                Demo repository (pallets/flask) status & sample questions.
POST   /api/index               Start async repository indexing job (cloning -> chunking -> embedding -> ready).
GET    /api/index/status/{id}   Poll indexing job progress.
POST   /api/ingest              Synchronous repository ingestion (legacy/API compatible).
POST   /api/query               Run the RAG pipeline against an indexed repository (rate-limited).
DELETE /api/repo/{repo_id}      Remove all vectors and the cloned workspace.
GET    /api/repos               List ingested repositories and metadata.
GET    /api/stats               Collection statistics.
GET    /                        Dashboard UI / API landing page.
"""

import asyncio
import gc
import logging
import os
import sys
import threading
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from typing import Any, AsyncGenerator, Callable, Deque, Dict, List, Optional

import uvicorn
from fastapi import FastAPI, HTTPException, Path, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from groq import APIError as GroqAPIError
from groq import RateLimitError as GroqRateLimitError

from config import get_settings
from database import (
    delete_repo_vectors,
    get_collection_stats,
    repo_has_vectors,
    upsert_chunks,
)
from schemas import (
    DeleteResponse,
    DemoInfoResponse,
    ErrorDetail,
    HealthResponse,
    IndexJobResponse,
    IndexStatusResponse,
    IngestRequest,
    IngestResponse,
    QueryRequest,
    QueryResponse,
)
from services.ingestion import (
    RepoTooLargeError,
    clone_repository,
    delete_repository_workspace,
    get_repo_record,
    list_repo_records,
    parse_github_owner_repo,
    register_repo,
    resolve_repo_id,
    unregister_repo,
    walk_repository,
)
from services.parser import parse_repository
from services.rag import _get_embedding_model, embed_texts, run_rag_pipeline

# ── Logging configuration ─────────────────────────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
    datefmt="%Y-%m-%dT%H:%M:%S",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger(__name__)

# ── Demo sample questions ─────────────────────────────────────────────────────

DEMO_SAMPLE_QUESTIONS: List[str] = [
    "How does Flask route incoming HTTP requests to view functions?",
    "How does Flask manage the application context and request context?",
    "How are Blueprints registered and resolved onto a Flask app?",
    "How does Flask handle exceptions and custom error handlers?",
]

# ── In-memory job tracker & rate limiter ──────────────────────────────────────

_jobs_lock = threading.Lock()
_index_jobs: Dict[str, Dict[str, Any]] = {}

_demo_lock = threading.Lock()
_demo_state: Dict[str, Any] = {
    "ready": False,
    "stage": "initializing",
    "total_files": 0,
    "total_chunks": 0,
    "error": None,
}


class SlidingWindowRateLimiter:
    """Thread-safe per-IP sliding window rate limiter."""

    def __init__(self, max_requests: int, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check_and_record(self, key: str) -> Optional[int]:
        """
        Record a request for ``key`` if under the limit.

        Returns ``None`` if allowed, or ``retry_after_seconds`` (>= 1) if blocked.
        """
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            dq = self._hits[key]
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= self.max_requests:
                retry_after = max(1, int(self.window_seconds - (now - dq[0])) + 1)
                return retry_after
            dq.append(now)
            return None


_query_rate_limiter: Optional[SlidingWindowRateLimiter] = None


def _get_query_rate_limiter() -> SlidingWindowRateLimiter:
    global _query_rate_limiter
    if _query_rate_limiter is None:
        settings = get_settings()
        _query_rate_limiter = SlidingWindowRateLimiter(
            max_requests=settings.RATE_LIMIT_PER_MINUTE,
            window_seconds=60,
        )
    return _query_rate_limiter


def _get_client_ip(request: Request) -> str:
    forwarded_for = request.headers.get("x-forwarded-for")
    if forwarded_for:
        return forwarded_for.split(",")[0].strip()
    real_ip = request.headers.get("x-real-ip")
    if real_ip:
        return real_ip.strip()
    return request.client.host if request.client else "unknown"


# ── Shared ingestion runner ───────────────────────────────────────────────────


def _execute_ingestion_pipeline(
    repo_url: str,
    repo_id: str,
    is_demo: bool = False,
    on_stage: Optional[Callable[[str, int, int, int, str], None]] = None,
) -> Dict[str, Any]:
    """
    Execute clone -> walk -> parse -> embed -> upsert using existing RAG/parser services.

    ``on_stage(stage, progress, total_files, total_chunks, message)`` is invoked
    as the pipeline progresses through ``cloning``, ``chunking``, ``embedding``, ``ready``.
    """
    def _report(
        stage: str,
        progress: int,
        total_files: int = 0,
        total_chunks: int = 0,
        message: str = "",
    ) -> None:
        if on_stage:
            on_stage(stage, progress, total_files, total_chunks, message)

    logger.info("Starting ingestion for repo_id='%s' (%s).", repo_id, repo_url)
    _report("cloning", 15, 0, 0, "Shallow cloning repository and checking size limit...")

    # 1. Delta-index: purge existing vectors
    deleted = delete_repo_vectors(repo_id)
    if deleted > 0:
        logger.info("Removed %d stale vectors for repo_id='%s'.", deleted, repo_id)

    # 2. Clone the repository (enforces MAX_REPO_SIZE_MB)
    clone_path = clone_repository(repo_url, repo_id)

    # 3. Walk & collect files
    _report("chunking", 40, 0, 0, "Walking repository tree and parsing code language-aware...")
    file_records = list(walk_repository(clone_path))
    if is_demo:
        # Keep demo pre-indexing lightweight for 512 MB free-tier containers
        src_only = [f for f in file_records if f.relative_path.startswith("src/")]
        if src_only:
            file_records = src_only
    total_files = len(file_records)
    logger.info("Collected %d source file(s) for indexing.", total_files)

    if total_files == 0:
        delete_repository_workspace(repo_id)
        return {
            "repo_id": repo_id,
            "total_chunks": 0,
            "total_files": 0,
            "message": (
                "No indexable source files found in the repository. "
                "All files may have been excluded by the content filter."
            ),
        }

    # 4. Parse into chunks
    chunk_records = parse_repository(file_records, repo_id)
    total_chunks = len(chunk_records)
    logger.info("Generated %d chunk(s) from %d file(s).", total_chunks, total_files)

    if total_chunks == 0:
        delete_repository_workspace(repo_id)
        return {
            "repo_id": repo_id,
            "total_chunks": 0,
            "total_files": total_files,
            "message": "Parsing produced no chunks. Check file contents.",
        }

    # 5. Embed all chunks in memory-friendly batches
    _report(
        "embedding",
        65,
        total_files,
        total_chunks,
        f"Embedding {total_chunks} code chunks across {total_files} files...",
    )
    texts = [cr.content for cr in chunk_records]
    EMBED_BATCH = 64
    all_vectors = []
    for batch_start in range(0, total_chunks, EMBED_BATCH):
        batch_texts = texts[batch_start: batch_start + EMBED_BATCH]
        batch_vectors = embed_texts(batch_texts)
        all_vectors.extend(batch_vectors)
        logger.info(
            "Embedded batch %d/%d (%d texts).",
            batch_start // EMBED_BATCH + 1,
            (total_chunks + EMBED_BATCH - 1) // EMBED_BATCH,
            len(batch_texts),
        )

    # 6. Write to ChromaDB
    _report("embedding", 90, total_files, total_chunks, "Storing vectors in ChromaDB...")
    ids = [cr.chunk_id for cr in chunk_records]
    metadatas = [cr.to_metadata() for cr in chunk_records]
    upsert_chunks(
        ids=ids,
        embeddings=all_vectors,
        documents=texts,
        metadatas=metadatas,
    )
    del all_vectors, texts, ids, metadatas, chunk_records, file_records
    gc.collect()

    register_repo(
        repo_id=repo_id,
        repo_url=repo_url,
        total_files=total_files,
        total_chunks=total_chunks,
        is_demo=is_demo,
    )

    logger.info(
        "Ingestion complete for repo_id='%s': %d file(s), %d chunk(s).",
        repo_id,
        total_files,
        total_chunks,
    )
    _report("ready", 100, total_files, total_chunks, "Repository indexed and ready for questions.")

    return {
        "repo_id": repo_id,
        "total_chunks": total_chunks,
        "total_files": total_files,
        "message": "Repository indexed successfully.",
    }


async def _preindex_demo_repo() -> None:
    """Background startup task that ensures pallets/flask is indexed and model is warm."""
    settings = get_settings()
    demo_id = settings.DEMO_REPO_ID
    demo_url = settings.DEMO_REPO_URL
    loop = asyncio.get_running_loop()

    def _run_demo_setup() -> None:
        try:
            # Warm up embedding model so first query has zero cold-start model load
            _get_embedding_model()

            if repo_has_vectors(demo_id):
                existing = get_repo_record(demo_id) or {}
                if not existing:
                    register_repo(
                        repo_id=demo_id,
                        repo_url=demo_url,
                        total_files=existing.get("total_files", 0),
                        total_chunks=existing.get("total_chunks", 0),
                        is_demo=True,
                    )
                with _demo_lock:
                    _demo_state.update(
                        {
                            "ready": True,
                            "stage": "ready",
                            "total_files": existing.get("total_files", 0),
                            "total_chunks": existing.get("total_chunks", 0),
                            "error": None,
                        }
                    )
                logger.info("Demo repo '%s' already present in ChromaDB.", demo_id)
                return

            def _on_stage(
                stage: str, progress: int, total_files: int, total_chunks: int, message: str
            ) -> None:
                with _demo_lock:
                    _demo_state.update(
                        {
                            "ready": stage == "ready",
                            "stage": stage,
                            "total_files": total_files,
                            "total_chunks": total_chunks,
                        }
                    )

            result = _execute_ingestion_pipeline(
                repo_url=demo_url,
                repo_id=demo_id,
                is_demo=True,
                on_stage=_on_stage,
            )
            with _demo_lock:
                _demo_state.update(
                    {
                        "ready": True,
                        "stage": "ready",
                        "total_files": result["total_files"],
                        "total_chunks": result["total_chunks"],
                        "error": None,
                    }
                )
            logger.info("Demo repo '%s' pre-indexed successfully.", demo_id)
        except Exception as exc:
            logger.exception("Failed to pre-index demo repo '%s': %s", demo_id, exc)
            with _demo_lock:
                _demo_state.update(
                    {
                        "ready": False,
                        "stage": "error",
                        "error": str(exc),
                    }
                )

    await loop.run_in_executor(None, _run_demo_setup)


# ── Lifespan ──────────────────────────────────────────────────────────────────


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """FastAPI lifespan context manager."""
    logger.info("=== RepoInsight AI starting up ===")
    demo_task: Optional[asyncio.Task] = None
    try:
        settings = get_settings()
        logger.info(
            "Configuration validated. ChromaDB dir: '%s', Repos dir: '%s'.",
            settings.CHROMA_DB_DIR,
            settings.REPOS_STORAGE_DIR,
        )
        stats = get_collection_stats()
        logger.info(
            "ChromaDB collection '%s' ready — %d existing vectors.",
            stats["collection_name"],
            stats["total_vectors"],
        )

        if settings.PREINDEX_DEMO_ON_STARTUP:
            demo_task = asyncio.create_task(_preindex_demo_repo())
        else:
            with _demo_lock:
                _demo_state["stage"] = "disabled"
    except Exception as exc:
        logger.critical("Startup failed: %s", exc, exc_info=True)
        raise

    yield  # Application runs here

    if demo_task and not demo_task.done():
        demo_task.cancel()
    logger.info("=== RepoInsight AI shutting down ===")


# ── FastAPI application ────────────────────────────────────────────────────────

app = FastAPI(
    title="RepoInsight AI",
    description=(
        "Production-grade Retrieval-Augmented Generation (RAG) service for "
        "codebase intelligence. Clone any Git repository, index it semantically, "
        "and ask natural-language questions grounded in verified source code."
    ),
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
    lifespan=lifespan,
    responses={
        422: {"description": "Validation Error"},
        500: {"model": ErrorDetail, "description": "Internal Server Error"},
    },
)

# ── Middleware ────────────────────────────────────────────────────────────────

_settings_for_cors = get_settings()
_allowed_origins = [
    origin.strip()
    for origin in _settings_for_cors.ALLOWED_ORIGINS.split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_origin_regex=_settings_for_cors.ALLOWED_ORIGIN_REGEX or None,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_timing_middleware(request: Request, call_next):
    """Log each request's method, path, status code, and wall-clock duration."""
    start = time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (time.perf_counter() - start) * 1000
    logger.info(
        "%s %s → %d (%.1f ms)",
        request.method,
        request.url.path,
        response.status_code,
        elapsed_ms,
    )
    return response


# ── Exception handlers ────────────────────────────────────────────────────────


@app.exception_handler(Exception)
async def generic_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Catch-all handler that converts unexpected exceptions into structured 500 responses."""
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content=ErrorDetail(
            error="InternalServerError",
            detail=str(exc),
        ).model_dump(),
    )


# ── Health & Landing Endpoints ────────────────────────────────────────────────


@app.get(
    "/health",
    summary="Health check",
    tags=["Health"],
    response_model=HealthResponse,
)
async def health_check() -> HealthResponse:
    """Return service health, ChromaDB vector count, and demo readiness."""
    settings = get_settings()
    stats = get_collection_stats()
    with _demo_lock:
        demo_ready = bool(_demo_state["ready"])
        demo_stage = str(_demo_state["stage"])
    return HealthResponse(
        status="ok",
        version="1.0.0",
        total_vectors=stats["total_vectors"],
        demo_repo_id=settings.DEMO_REPO_ID,
        demo_ready=demo_ready,
        demo_stage=demo_stage,
    )


@app.get(
    "/api/demo",
    summary="Demo repository metadata",
    tags=["Repository"],
    response_model=DemoInfoResponse,
)
async def get_demo_info() -> DemoInfoResponse:
    """Return readiness status and sample questions for the pre-indexed demo repo."""
    settings = get_settings()
    with _demo_lock:
        state_copy = dict(_demo_state)
    return DemoInfoResponse(
        repo_id=settings.DEMO_REPO_ID,
        repo_url=settings.DEMO_REPO_URL,
        ready=bool(state_copy["ready"]),
        stage=str(state_copy["stage"]),
        total_files=int(state_copy["total_files"]),
        total_chunks=int(state_copy["total_chunks"]),
        sample_questions=DEMO_SAMPLE_QUESTIONS,
    )


@app.get(
    "/",
    summary="Dashboard UI",
    tags=["UI"],
    response_class=HTMLResponse,
)
async def root() -> HTMLResponse:
    """Serve the legacy backend HTML dashboard or a clean API info response."""
    if os.path.exists("index.html"):
        with open("index.html", "r", encoding="utf-8") as f:
            return HTMLResponse(content=f.read(), status_code=200)
    return HTMLResponse(
        content="<h1>RepoInsight AI API</h1><p>Visit <a href='/docs'>/docs</a> for API documentation.</p>",
        status_code=200,
    )


@app.get(
    "/api/repos",
    summary="List ingested repositories",
    tags=["Repository"],
    response_model=Dict[str, Any],
)
async def list_repositories() -> Dict[str, Any]:
    """Return all currently ingested repository IDs and metadata."""
    settings = get_settings()
    storage_dir = settings.REPOS_STORAGE_DIR
    repo_ids: List[str] = []
    if os.path.exists(storage_dir):
        for entry in sorted(os.listdir(storage_dir)):
            if os.path.isdir(os.path.join(storage_dir, entry)):
                repo_ids.append(entry)

    registry = list_repo_records()
    for reg_id in registry:
        if reg_id not in repo_ids and repo_has_vectors(reg_id):
            repo_ids.append(reg_id)

    details = []
    for rid in repo_ids:
        rec = registry.get(rid, {})
        details.append(
            {
                "repo_id": rid,
                "repo_url": rec.get("repo_url"),
                "total_files": rec.get("total_files", 0),
                "total_chunks": rec.get("total_chunks", 0),
                "is_demo": bool(rec.get("is_demo", rid == settings.DEMO_REPO_ID)),
            }
        )

    return {"repos": repo_ids, "details": details}


@app.get(
    "/api/stats",
    summary="Collection statistics",
    tags=["Health"],
    response_model=Dict[str, Any],
)
async def get_stats() -> Dict[str, Any]:
    """Return current ChromaDB collection statistics."""
    return get_collection_stats()


# ── Async Indexing Endpoints (used by Next.js frontend) ──────────────────────


def _urls_match_demo(repo_url: str, demo_url: str) -> bool:
    parsed_req = parse_github_owner_repo(repo_url)
    parsed_demo = parse_github_owner_repo(demo_url)
    if parsed_req and parsed_demo:
        return (
            parsed_req[0].lower() == parsed_demo[0].lower()
            and parsed_req[1].lower() == parsed_demo[1].lower()
        )
    return repo_url.strip().rstrip("/").removesuffix(".git").lower() == demo_url.lower()


@app.post(
    "/api/index",
    summary="Start async repository indexing",
    tags=["Repository"],
    response_model=IndexJobResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_index_job(payload: IngestRequest) -> IndexJobResponse:
    """
    Start an asynchronous repository indexing job and return a ``job_id`` for
    polling progress via ``GET /api/index/status/{job_id}``.
    """
    settings = get_settings()
    clean_url = payload.repo_url.strip()

    # If the user submits the pre-indexed demo repo (pallets/flask) and it's ready, return instantly
    if payload.repo_id is None and _urls_match_demo(clean_url, settings.DEMO_REPO_URL):
        with _demo_lock:
            demo_ready = bool(_demo_state["ready"])
            demo_files = int(_demo_state["total_files"])
            demo_chunks = int(_demo_state["total_chunks"])
        if demo_ready and repo_has_vectors(settings.DEMO_REPO_ID):
            job_id = str(uuid.uuid4())
            with _jobs_lock:
                _index_jobs[job_id] = {
                    "job_id": job_id,
                    "repo_id": settings.DEMO_REPO_ID,
                    "repo_url": settings.DEMO_REPO_URL,
                    "stage": "ready",
                    "progress": 100,
                    "total_files": demo_files,
                    "total_chunks": demo_chunks,
                    "message": "Pre-indexed demo repository is ready!",
                    "error": None,
                }
            return IndexJobResponse(
                job_id=job_id,
                repo_id=settings.DEMO_REPO_ID,
                repo_url=settings.DEMO_REPO_URL,
                stage="ready",
                message="Pre-indexed demo repository is ready!",
                total_files=demo_files,
                total_chunks=demo_chunks,
            )

    repo_id = resolve_repo_id(clean_url, payload.repo_id)
    job_id = str(uuid.uuid4())

    with _jobs_lock:
        _index_jobs[job_id] = {
            "job_id": job_id,
            "repo_id": repo_id,
            "repo_url": clean_url.rstrip("/").removesuffix(".git"),
            "stage": "cloning",
            "progress": 10,
            "total_files": 0,
            "total_chunks": 0,
            "message": "Starting repository clone...",
            "error": None,
        }

    loop = asyncio.get_running_loop()

    def _run_job() -> None:
        def _on_stage(
            stage: str, progress: int, total_files: int, total_chunks: int, message: str
        ) -> None:
            with _jobs_lock:
                if job_id in _index_jobs:
                    _index_jobs[job_id].update(
                        {
                            "stage": stage,
                            "progress": progress,
                            "total_files": total_files,
                            "total_chunks": total_chunks,
                            "message": message,
                        }
                    )

        try:
            result = _execute_ingestion_pipeline(
                repo_url=clean_url,
                repo_id=repo_id,
                is_demo=False,
                on_stage=_on_stage,
            )
            with _jobs_lock:
                if job_id in _index_jobs:
                    if result["total_chunks"] == 0:
                        _index_jobs[job_id].update(
                            {
                                "stage": "error",
                                "progress": 100,
                                "total_files": result["total_files"],
                                "total_chunks": 0,
                                "message": result["message"],
                                "error": result["message"],
                            }
                        )
                    else:
                        _index_jobs[job_id].update(
                            {
                                "stage": "ready",
                                "progress": 100,
                                "total_files": result["total_files"],
                                "total_chunks": result["total_chunks"],
                                "message": result["message"],
                                "error": None,
                            }
                        )
        except RepoTooLargeError as exc:
            logger.warning("Job %s rejected (too large): %s", job_id, exc)
            with _jobs_lock:
                if job_id in _index_jobs:
                    _index_jobs[job_id].update(
                        {
                            "stage": "error",
                            "progress": 0,
                            "message": str(exc),
                            "error": str(exc),
                        }
                    )
        except Exception as exc:
            logger.exception("Async indexing job %s failed: %s", job_id, exc)
            with _jobs_lock:
                if job_id in _index_jobs:
                    _index_jobs[job_id].update(
                        {
                            "stage": "error",
                            "progress": 0,
                            "message": f"Indexing failed: {exc}",
                            "error": str(exc),
                        }
                    )

    loop.run_in_executor(None, _run_job)

    return IndexJobResponse(
        job_id=job_id,
        repo_id=repo_id,
        repo_url=clean_url.rstrip("/").removesuffix(".git"),
        stage="cloning",
        message="Indexing job started.",
    )


@app.get(
    "/api/index/status/{job_id}",
    summary="Check indexing job status",
    tags=["Repository"],
    response_model=IndexStatusResponse,
    responses={404: {"model": ErrorDetail, "description": "Job not found"}},
)
async def get_index_status(job_id: str) -> IndexStatusResponse:
    """Return the current stage and progress of an async indexing job."""
    with _jobs_lock:
        job = _index_jobs.get(job_id)
        if not job:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Indexing job '{job_id}' not found.",
            )
        return IndexStatusResponse(**job)


# ── POST /api/ingest (synchronous) ───────────────────────────────────────────


@app.post(
    "/api/ingest",
    summary="Ingest a Git repository (synchronous)",
    tags=["Repository"],
    response_model=IngestResponse,
    status_code=status.HTTP_200_OK,
    responses={
        400: {"model": ErrorDetail, "description": "Invalid request payload"},
        413: {"model": ErrorDetail, "description": "Repository exceeds size limit"},
        422: {"description": "Validation Error"},
        500: {"model": ErrorDetail, "description": "Ingestion pipeline failure"},
    },
)
async def ingest_repository(payload: IngestRequest) -> IngestResponse:
    """Clone, parse, embed, and index a Git repository synchronously."""
    loop = asyncio.get_running_loop()

    def _run_ingestion() -> Dict[str, Any]:
        repo_id = resolve_repo_id(payload.repo_url, payload.repo_id)
        try:
            return _execute_ingestion_pipeline(
                repo_url=payload.repo_url,
                repo_id=repo_id,
                is_demo=False,
            )
        except RepoTooLargeError as exc:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=str(exc),
            ) from exc
        except RuntimeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc

    try:
        result = await loop.run_in_executor(None, _run_ingestion)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Ingestion pipeline failed for '%s'.", payload.repo_url)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Ingestion failed: {exc}",
        ) from exc

    return IngestResponse(
        status="success",
        repo_id=result["repo_id"],
        total_chunks=result["total_chunks"],
        total_files=result["total_files"],
        message=result["message"],
    )


# ── POST /api/query ────────────────────────────────────────────────────────────


@app.post(
    "/api/query",
    summary="Query an indexed repository",
    tags=["Query"],
    response_model=QueryResponse,
    status_code=status.HTTP_200_OK,
    responses={
        404: {"model": ErrorDetail, "description": "Repository not indexed"},
        422: {"description": "Validation Error"},
        429: {"model": ErrorDetail, "description": "Rate limit exceeded"},
        500: {"model": ErrorDetail, "description": "RAG pipeline failure"},
    },
)
async def query_repository(payload: QueryRequest, request: Request) -> QueryResponse:
    """Run the full RAG pipeline against an indexed repository (rate-limited per IP)."""
    client_ip = _get_client_ip(request)
    retry_after = _get_query_rate_limiter().check_and_record(client_ip)
    if retry_after is not None:
        settings = get_settings()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Rate limit exceeded ({settings.RATE_LIMIT_PER_MINUTE} questions/minute). "
                f"Please wait {retry_after}s and try again."
            ),
            headers={"Retry-After": str(retry_after)},
        )

    loop = asyncio.get_running_loop()
    start = time.perf_counter()

    def _run_query() -> Dict[str, Any]:
        try:
            answer, sources = run_rag_pipeline(
                repo_id=payload.repo_id,
                query=payload.query,
            )
        except RuntimeError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(exc),
            ) from exc
        except GroqRateLimitError as exc:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Upstream Groq API rate limit reached. Please try again in a few seconds.",
            ) from exc
        except GroqAPIError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Groq API error: {exc}",
            ) from exc
        return {"answer": answer, "sources": sources}

    try:
        result = await loop.run_in_executor(None, _run_query)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception(
            "RAG pipeline failed for repo_id='%s', query='%s'.",
            payload.repo_id,
            payload.query[:80],
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Query pipeline failed: {exc}",
        ) from exc

    elapsed_ms = round((time.perf_counter() - start) * 1000, 1)
    repo_rec = get_repo_record(payload.repo_id) or {}
    settings = get_settings()
    repo_url = repo_rec.get("repo_url")
    if not repo_url and payload.repo_id == settings.DEMO_REPO_ID:
        repo_url = settings.DEMO_REPO_URL

    return QueryResponse(
        answer=result["answer"],
        sources=result["sources"],
        repo_id=payload.repo_id,
        repo_url=repo_url,
        response_time_ms=elapsed_ms,
    )


# ── DELETE /api/repo/{repo_id} ────────────────────────────────────────────────


@app.delete(
    "/api/repo/{repo_id}",
    summary="Delete a repository and its vectors",
    tags=["Repository"],
    response_model=DeleteResponse,
    status_code=status.HTTP_200_OK,
    responses={
        404: {"model": ErrorDetail, "description": "Repository not found"},
        500: {"model": ErrorDetail, "description": "Deletion failure"},
    },
)
async def delete_repository(
    repo_id: str = Path(
        ...,
        description="The repository namespace identifier to delete.",
        min_length=1,
        max_length=128,
        examples=["fastapi-main"],
    ),
) -> DeleteResponse:
    """Delete all vectors for a repository from ChromaDB and remove its cloned workspace."""
    loop = asyncio.get_running_loop()

    def _run_deletion() -> Dict[str, Any]:
        deleted_vectors = delete_repo_vectors(repo_id)
        workspace_deleted = delete_repository_workspace(repo_id)
        unregister_repo(repo_id)
        return {
            "deleted_vectors": deleted_vectors,
            "workspace_deleted": workspace_deleted,
        }

    try:
        result = await loop.run_in_executor(None, _run_deletion)
    except Exception as exc:
        logger.exception("Deletion failed for repo_id='%s'.", repo_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Deletion failed: {exc}",
        ) from exc

    deleted_vectors = result["deleted_vectors"]
    workspace_deleted = result["workspace_deleted"]

    parts = []
    if deleted_vectors > 0:
        parts.append(f"{deleted_vectors} vector(s) removed from ChromaDB")
    else:
        parts.append("No vectors found in ChromaDB for this repo_id")

    if workspace_deleted:
        parts.append("cloned workspace deleted from disk")
    else:
        parts.append("no cloned workspace found on disk")

    message = "; ".join(parts) + "."

    return DeleteResponse(
        status="success",
        repo_id=repo_id,
        message=message,
    )


# ── Entry point ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=port,
        reload=False,
        log_level="info",
        access_log=False,
    )
