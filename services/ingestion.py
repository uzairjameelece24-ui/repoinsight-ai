"""
services/ingestion.py — Repository cloning and file-system traversal.

Responsibilities
----------------
1. Clone a remote Git repository into a local workspace directory.
2. Walk the file tree recursively, applying an immutable exclusion filter.
3. Read each accepted file as UTF-8 text (skipping undecodable binary files).
4. Hand off the collected ``FileRecord`` objects to the parser service.
5. Clean up the cloned workspace when explicitly asked (via the delete endpoint).

Design Notes
------------
* All I/O is synchronous and run inside FastAPI's ``run_in_executor`` at the
  endpoint layer, so the event loop is never blocked.
* The exclusion filter is defined as a frozenset (immutable, O(1) lookup).
* GitPython's ``Repo.clone_from`` is used for cloning; shallow clones
  (depth=1) are performed to minimise disk usage and clone latency.
"""

import hashlib
import json
import logging
import os
import re
import shutil
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Generator, List, Optional, Tuple

import git
import httpx
from git.exc import GitCommandError, InvalidGitRepositoryError

from config import get_settings

logger = logging.getLogger(__name__)

_registry_lock = threading.Lock()


class RepoTooLargeError(RuntimeError):
    """Raised when a repository exceeds the configured maximum size limit."""
    pass


# ── Exclusion filter ─────────────────────────────────────────────────────────

#: Immutable set of directory names and file extensions that must be skipped.
#: Checked against both directory entries and individual file suffixes.
EXCLUDED_DIRS: frozenset = frozenset(
    {
        ".git",
        "node_modules",
        "__pycache__",
        ".venv",
        "venv",
        ".env",
        "env",
        ".tox",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        "dist",
        "build",
        ".next",
        ".nuxt",
        "coverage",
        ".coverage",
        "htmlcoverage",
        ".idea",
        ".vscode",
        ".DS_Store",
    }
)

#: File names that should always be excluded regardless of extension.
EXCLUDED_FILENAMES: frozenset = frozenset(
    {
        "package-lock.json",
        "yarn.lock",
        "poetry.lock",
        "pnpm-lock.yaml",
        "Pipfile.lock",
        "composer.lock",
        "Cargo.lock",
        "Gemfile.lock",
        ".DS_Store",
        "Thumbs.db",
    }
)

#: File extensions that are binary or otherwise non-parseable as source code.
EXCLUDED_EXTENSIONS: frozenset = frozenset(
    {
        # Data / config blobs
        ".json",
        ".lock",
        # Images
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".svg",
        ".ico",
        ".webp",
        ".bmp",
        ".tiff",
        ".tif",
        # Documents / archives
        ".pdf",
        ".zip",
        ".tar",
        ".gz",
        ".bz2",
        ".xz",
        ".7z",
        ".rar",
        # Compiled / binary
        ".pyc",
        ".pyo",
        ".so",
        ".dll",
        ".dylib",
        ".exe",
        ".bin",
        ".obj",
        ".o",
        ".a",
        ".lib",
        ".wasm",
        # Media
        ".mp3",
        ".mp4",
        ".wav",
        ".ogg",
        ".flac",
        ".avi",
        ".mov",
        # Fonts
        ".ttf",
        ".otf",
        ".woff",
        ".woff2",
        ".eot",
        # Database files
        ".db",
        ".sqlite",
        ".sqlite3",
    }
)

#: Maximum file size (bytes) to read. Files larger than this are skipped to
#: avoid loading huge auto-generated or minified files into memory.
MAX_FILE_SIZE_BYTES: int = 500_000  # 500 KB


# ── Data structures ──────────────────────────────────────────────────────────


@dataclass
class FileRecord:
    """
    Represents a single source file read from the repository.

    Attributes
    ----------
    relative_path : str
        Path relative to the repository root (forward-slash separated).
    absolute_path : str
        Absolute path on the local filesystem.
    content : str
        Full UTF-8 decoded text content of the file.
    extension : str
        Lower-cased file extension including the leading dot (e.g. ``".py"``).
    size_bytes : int
        File size in bytes.
    """

    relative_path: str
    absolute_path: str
    content: str
    extension: str
    size_bytes: int


# ── Utility helpers ───────────────────────────────────────────────────────────


def _derive_repo_id(repo_url: str) -> str:
    """
    Derive a stable, URL-safe repo_id slug from a repository URL.

    The slug is the last path component of the URL with ``.git`` stripped,
    combined with the first 8 characters of the URL's SHA-256 digest to
    guarantee uniqueness across forks.

    Parameters
    ----------
    repo_url : str
        The repository remote URL.

    Returns
    -------
    str
        A stable, filesystem-safe slug such as ``"fastapi-a1b2c3d4"``.
    """
    # Extract the repo name from the last URL path segment
    name_part = re.split(r"[/:]", repo_url.rstrip("/"))[-1]
    name_part = re.sub(r"\.git$", "", name_part, flags=re.IGNORECASE)
    name_part = re.sub(r"[^a-zA-Z0-9_\-]", "-", name_part)

    # Append a short hash for uniqueness
    url_hash = hashlib.sha256(repo_url.encode()).hexdigest()[:8]
    return f"{name_part}-{url_hash}"


def _get_clone_dir(repo_id: str) -> Path:
    """
    Return the absolute path of the local clone directory for ``repo_id``.

    Parameters
    ----------
    repo_id : str
        Repository namespace identifier.

    Returns
    -------
    Path
        Absolute path; the parent directory is guaranteed to exist after this call.
    """
    settings = get_settings()
    base = Path(settings.REPOS_STORAGE_DIR).resolve()
    base.mkdir(parents=True, exist_ok=True)
    return base / repo_id


def _is_excluded_path(path: Path) -> bool:
    """
    Return ``True`` if ``path`` (file or directory) should be skipped.

    Checks are performed in order of cost (cheapest first):
    1. Any path component matches ``EXCLUDED_DIRS``.
    2. File name is in ``EXCLUDED_FILENAMES``.
    3. File extension is in ``EXCLUDED_EXTENSIONS``.

    Parameters
    ----------
    path : Path
        Path to evaluate.

    Returns
    -------
    bool
    """
    # 1. Check all path components for excluded directory names
    for part in path.parts:
        if part in EXCLUDED_DIRS:
            return True

    # 2. Check the filename itself
    if path.name in EXCLUDED_FILENAMES:
        return True

    # 3. Check the extension
    if path.suffix.lower() in EXCLUDED_EXTENSIONS:
        return True

    return False


def _is_likely_binary(file_path: Path) -> bool:
    """
    Heuristically detect binary files by scanning the first 8 KB for null bytes.

    Parameters
    ----------
    file_path : Path
        Path to the file.

    Returns
    -------
    bool
        ``True`` if the file appears to be binary.
    """
    try:
        with open(file_path, "rb") as fh:
            chunk = fh.read(8192)
        return b"\x00" in chunk
    except OSError:
        return True


def parse_github_owner_repo(repo_url: str) -> Optional[Tuple[str, str]]:
    """
    Extract ``(owner, repo)`` from a GitHub HTTPS or SSH URL.
    Returns ``None`` if the URL is not a recognized GitHub repository URL.
    """
    cleaned = repo_url.strip().rstrip("/")
    if cleaned.endswith(".git"):
        cleaned = cleaned[:-4]

    https_match = re.match(
        r"^https?://(?:www\.)?github\.com/([A-Za-z0-9_.\-]+)/([A-Za-z0-9_.\-]+)$",
        cleaned,
    )
    if https_match:
        return https_match.group(1), https_match.group(2)

    ssh_match = re.match(
        r"^git@github\.com:([A-Za-z0-9_.\-]+)/([A-Za-z0-9_.\-]+)$",
        cleaned,
    )
    if ssh_match:
        return ssh_match.group(1), ssh_match.group(2)

    return None


def check_github_repo_size(repo_url: str, max_size_mb: int) -> None:
    """
    Query the GitHub REST API for repository size before cloning.
    Raises ``RepoTooLargeError`` if GitHub reports a size above ``max_size_mb``.
    Silently falls back to post-clone disk checks if the API is unreachable or rate-limited.
    """
    parsed = parse_github_owner_repo(repo_url)
    if not parsed:
        return

    owner, repo = parsed
    api_url = f"https://api.github.com/repos/{owner}/{repo}"
    try:
        with httpx.Client(timeout=5.0, follow_redirects=True) as client:
            resp = client.get(
                api_url,
                headers={"Accept": "application/vnd.github+json", "User-Agent": "RepoInsightAI/1.0"},
            )
        if resp.status_code == 200:
            size_kb = resp.json().get("size", 0)
            size_mb = size_kb / 1024.0
            if size_mb > max_size_mb:
                raise RepoTooLargeError(
                    f"Repository '{owner}/{repo}' is {size_mb:.1f} MB, which exceeds "
                    f"the {max_size_mb} MB limit."
                )
        elif resp.status_code == 404:
            raise RuntimeError(
                f"GitHub repository '{owner}/{repo}' was not found or is private."
            )
    except (RepoTooLargeError, RuntimeError):
        raise
    except Exception as exc:
        logger.debug("Pre-clone GitHub size check skipped for '%s': %s", repo_url, exc)


def get_directory_size_bytes(path: Path) -> int:
    """Compute total disk size in bytes of all files under ``path``."""
    total = 0
    for dirpath, _, filenames in os.walk(path):
        for fname in filenames:
            fp = Path(dirpath) / fname
            try:
                if not fp.is_symlink():
                    total += fp.stat().st_size
            except OSError:
                continue
    return total


def _registry_path() -> Path:
    settings = get_settings()
    base = Path(settings.CHROMA_DB_DIR).resolve()
    base.mkdir(parents=True, exist_ok=True)
    return base / "repo_registry.json"


def _load_registry_unlocked() -> Dict[str, Dict[str, Any]]:
    path = _registry_path()
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def register_repo(
    repo_id: str,
    repo_url: str,
    total_files: int = 0,
    total_chunks: int = 0,
    is_demo: bool = False,
) -> None:
    """Persist repository metadata (URL, counts, demo flag) to disk."""
    with _registry_lock:
        data = _load_registry_unlocked()
        data[repo_id] = {
            "repo_id": repo_id,
            "repo_url": repo_url.rstrip("/").removesuffix(".git"),
            "total_files": total_files,
            "total_chunks": total_chunks,
            "is_demo": is_demo,
        }
        _registry_path().write_text(json.dumps(data, indent=2), encoding="utf-8")


def unregister_repo(repo_id: str) -> None:
    """Remove repository metadata from disk registry."""
    with _registry_lock:
        data = _load_registry_unlocked()
        if repo_id in data:
            del data[repo_id]
            _registry_path().write_text(json.dumps(data, indent=2), encoding="utf-8")


def get_repo_record(repo_id: str) -> Optional[Dict[str, Any]]:
    """Fetch stored metadata for ``repo_id`` if present."""
    with _registry_lock:
        return _load_registry_unlocked().get(repo_id)


def list_repo_records() -> Dict[str, Dict[str, Any]]:
    """Return all registered repository metadata keyed by ``repo_id``."""
    with _registry_lock:
        return _load_registry_unlocked()


# ── Core service functions ────────────────────────────────────────────────────


def clone_repository(repo_url: str, repo_id: str) -> Path:
    """
    Clone a remote Git repository into the local workspace.

    A shallow clone (``depth=1``) is performed to minimise disk usage and
    clone latency. If a clone directory already exists for ``repo_id``, it
    is deleted first to ensure a clean state. Enforces ``MAX_REPO_SIZE_MB``.

    Parameters
    ----------
    repo_url : str
        The remote repository URL.
    repo_id : str
        Unique identifier used to name the local clone directory.

    Returns
    -------
    Path
        Absolute path to the cloned repository root.

    Raises
    ------
    RepoTooLargeError
        If the repository exceeds ``MAX_REPO_SIZE_MB``.
    RuntimeError
        If the ``git clone`` operation fails for any reason.
    """
    settings = get_settings()
    max_mb = settings.MAX_REPO_SIZE_MB

    # Fast pre-flight check via GitHub REST API before downloading
    check_github_repo_size(repo_url, max_mb)

    clone_dir = _get_clone_dir(repo_id)

    # Wipe any existing clone to ensure a clean re-index
    if clone_dir.exists():
        logger.info("Removing existing clone at '%s'.", clone_dir)
        shutil.rmtree(clone_dir, ignore_errors=True)

    logger.info("Cloning '%s' → '%s' (depth=1).", repo_url, clone_dir)
    try:
        git.Repo.clone_from(
            repo_url,
            str(clone_dir),
            depth=1,
            single_branch=True,
        )
    except GitCommandError as exc:
        if clone_dir.exists():
            shutil.rmtree(clone_dir, ignore_errors=True)
        raise RuntimeError(
            f"Git clone failed for URL '{repo_url}': {exc}"
        ) from exc

    # Post-clone disk size enforcement
    size_bytes = get_directory_size_bytes(clone_dir)
    size_mb = size_bytes / (1024 * 1024)
    if size_mb > max_mb:
        logger.warning(
            "Cloned repo '%s' is %.1f MB (> %d MB limit). Cleaning up.",
            repo_id,
            size_mb,
            max_mb,
        )
        shutil.rmtree(clone_dir, ignore_errors=True)
        raise RepoTooLargeError(
            f"Repository size ({size_mb:.1f} MB) exceeds the {max_mb} MB limit."
        )

    logger.info("Clone complete: '%s' (%.2f MB).", clone_dir, size_mb)
    return clone_dir


def walk_repository(repo_root: Path) -> Generator[FileRecord, None, None]:
    """
    Recursively walk ``repo_root`` and yield ``FileRecord`` objects.

    Files are skipped if:
    * Any ancestor directory name is in ``EXCLUDED_DIRS``.
    * The file name is in ``EXCLUDED_FILENAMES``.
    * The file extension is in ``EXCLUDED_EXTENSIONS``.
    * The file is larger than ``MAX_FILE_SIZE_BYTES``.
    * The file appears to be binary (null-byte heuristic).
    * The file cannot be decoded as UTF-8.

    Parameters
    ----------
    repo_root : Path
        Absolute path to the repository root.

    Yields
    ------
    FileRecord
        One record per accepted source file.
    """
    repo_root = repo_root.resolve()

    for dirpath, dirnames, filenames in os.walk(repo_root):
        current_dir = Path(dirpath)

        # Prune excluded directories in-place (modifies os.walk traversal)
        dirnames[:] = [
            d for d in dirnames
            if d not in EXCLUDED_DIRS and not d.startswith(".")
        ]

        for filename in filenames:
            file_path = current_dir / filename

            # Apply exclusion filters
            if _is_excluded_path(file_path):
                logger.debug("Skipping excluded path: %s", file_path)
                continue

            # Size guard
            try:
                size = file_path.stat().st_size
            except OSError as exc:
                logger.warning("Cannot stat '%s': %s — skipping.", file_path, exc)
                continue

            if size == 0:
                logger.debug("Skipping empty file: %s", file_path)
                continue

            if size > MAX_FILE_SIZE_BYTES:
                logger.debug(
                    "Skipping oversized file (%d bytes): %s", size, file_path
                )
                continue

            # Binary heuristic
            if _is_likely_binary(file_path):
                logger.debug("Skipping binary file: %s", file_path)
                continue

            # UTF-8 decode
            try:
                content = file_path.read_text(encoding="utf-8", errors="strict")
            except UnicodeDecodeError:
                logger.debug("Skipping non-UTF-8 file: %s", file_path)
                continue
            except OSError as exc:
                logger.warning("Cannot read '%s': %s — skipping.", file_path, exc)
                continue

            # Compute relative path from repo root (forward slashes for portability)
            try:
                relative = file_path.relative_to(repo_root).as_posix()
            except ValueError:
                relative = str(file_path)

            yield FileRecord(
                relative_path=relative,
                absolute_path=str(file_path),
                content=content,
                extension=file_path.suffix.lower(),
                size_bytes=size,
            )


def delete_repository_workspace(repo_id: str) -> bool:
    """
    Delete the cloned repository workspace from disk.

    Parameters
    ----------
    repo_id : str
        Repository namespace identifier whose local clone should be removed.

    Returns
    -------
    bool
        ``True`` if the directory existed and was deleted; ``False`` otherwise.
    """
    clone_dir = _get_clone_dir(repo_id)
    if clone_dir.exists():
        shutil.rmtree(clone_dir, ignore_errors=True)
        logger.info("Deleted workspace for repo_id='%s' at '%s'.", repo_id, clone_dir)
        return True
    logger.info(
        "No workspace found for repo_id='%s' at '%s' — nothing deleted.",
        repo_id,
        clone_dir,
    )
    return False


def resolve_repo_id(repo_url: str, user_provided_id: Optional[str]) -> str:
    """
    Return the effective ``repo_id`` to use for a given ingestion request.

    If the user provided a ``repo_id``, it is returned as-is (already
    sanitised by Pydantic). Otherwise a stable slug is derived from the URL.

    Parameters
    ----------
    repo_url : str
        The repository URL (used for slug derivation if needed).
    user_provided_id : Optional[str]
        User-supplied repo_id from the request payload.

    Returns
    -------
    str
        The effective repo_id.
    """
    if user_provided_id:
        return user_provided_id
    return _derive_repo_id(repo_url)
