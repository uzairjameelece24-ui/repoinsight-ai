const DEFAULT_API_URL = "https://uzairjameelece24-ui--repoinsight-ai-fastapi-app.modal.run";
const rawEnvUrl = (process.env.NEXT_PUBLIC_API_URL || "").trim();
export const API_BASE_URL = (
  rawEnvUrl && !rawEnvUrl.includes("modal.com/apps/")
    ? rawEnvUrl
    : DEFAULT_API_URL
).replace(/\/+$/, "");

export const GITHUB_REPO_LINK = "https://github.com/uzairjameelece24-ui/repoinsight-ai";

export interface SourceReference {
  file_path: string;
  line_start: number;
  line_end: number;
  language: string;
  content: string;
}

export interface QueryResponse {
  answer: string;
  sources: SourceReference[];
  repo_id: string;
  repo_url?: string | null;
  response_time_ms?: number | null;
}

export type IndexStage = "queued" | "cloning" | "chunking" | "embedding" | "ready" | "error";

export interface IndexJobResponse {
  job_id: string;
  repo_id: string;
  repo_url: string;
  stage: IndexStage;
  message: string;
  total_files: number;
  total_chunks: number;
}

export interface IndexStatusResponse {
  job_id: string;
  repo_id: string;
  repo_url: string;
  stage: IndexStage;
  progress: number;
  total_files: number;
  total_chunks: number;
  message: string;
  error?: string | null;
}

export interface DemoInfoResponse {
  repo_id: string;
  repo_url: string;
  ready: boolean;
  stage: string;
  total_files: number;
  total_chunks: number;
  sample_questions: string[];
}

export interface HealthResponse {
  status: string;
  version: string;
  total_vectors: number;
  demo_repo_id: string;
  demo_ready: boolean;
  demo_stage: string;
}

export interface RepoDetail {
  repo_id: string;
  repo_url?: string | null;
  total_files: number;
  total_chunks: number;
  is_demo: boolean;
}

export class ApiError extends Error {
  status: number;
  retryAfter?: number;

  constructor(message: string, status: number, retryAfter?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function validateGitHubUrl(raw: string): {
  valid: boolean;
  normalized?: string;
  ownerRepo?: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: "Please enter a GitHub repository URL." };
  }

  // Allow shorthand owner/repo like "pallets/flask"
  const shorthandMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (shorthandMatch) {
    const normalized = `https://github.com/${shorthandMatch[1]}/${shorthandMatch[2]}`;
    return {
      valid: true,
      normalized,
      ownerRepo: `${shorthandMatch[1]}/${shorthandMatch[2]}`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: "Please enter a valid URL (e.g. https://github.com/pallets/flask).",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      valid: false,
      error: "URL must start with https://github.com/owner/repo.",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") {
    return {
      valid: false,
      error: "Please enter a public GitHub URL (e.g. https://github.com/owner/repo).",
    };
  }

  const parts = parsed.pathname
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean);

  if (parts.length < 2) {
    return {
      valid: false,
      error: "GitHub URL must include both owner and repository name (e.g. github.com/pallets/flask).",
    };
  }

  const normalized = `https://github.com/${parts[0]}/${parts[1]}`;
  return {
    valid: true,
    normalized,
    ownerRepo: `${parts[0]}/${parts[1]}`,
  };
}

export function buildGitHubLineUrl(
  repoUrl: string | null | undefined,
  filePath: string,
  lineStart: number,
  lineEnd: number
): string | null {
  if (!repoUrl) return null;
  const cleanBase = repoUrl.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  if (!cleanBase.includes("github.com")) return null;
  const cleanPath = filePath.replace(/^\/+/, "");
  const start = Math.max(1, lineStart || 1);
  const end = Math.max(start, lineEnd || start);
  return `${cleanBase}/blob/HEAD/${cleanPath}#L${start}-L${end}`;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  const retryHeader = res.headers.get("Retry-After");
  const retryAfter = retryHeader ? parseInt(retryHeader, 10) : undefined;

  let detail = `Request failed (${res.status})`;
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") {
      detail = data.detail;
    } else if (Array.isArray(data?.detail)) {
      detail = data.detail.map((d: { msg?: string }) => d.msg || JSON.stringify(d)).join(", ");
    } else if (typeof data?.message === "string") {
      detail = data.message;
    }
  } catch {
    // ignore json parse failure
  }

  if (res.status === 413) {
    detail = detail || "This repository exceeds the 50 MB size limit.";
  } else if (res.status === 429) {
    detail =
      detail ||
      "Rate limit reached (10 questions/minute). Please wait a few seconds before asking again.";
  }

  return new ApiError(detail, res.status, Number.isFinite(retryAfter) ? retryAfter : undefined);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new ApiError(
      "Unable to reach the RepoInsight backend. If the Space is waking up, wait a few seconds and retry.",
      0
    );
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  return res.json() as Promise<T>;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return apiFetch<HealthResponse>("/health", { method: "GET", cache: "no-store" });
}

export async function fetchDemoInfo(): Promise<DemoInfoResponse> {
  return apiFetch<DemoInfoResponse>("/api/demo", { method: "GET", cache: "no-store" });
}

export async function fetchRepos(): Promise<{ repos: string[]; details: RepoDetail[] }> {
  return apiFetch<{ repos: string[]; details: RepoDetail[] }>("/api/repos", {
    method: "GET",
    cache: "no-store",
  });
}

export async function startIndexing(repoUrl: string): Promise<IndexJobResponse> {
  return apiFetch<IndexJobResponse>("/api/index", {
    method: "POST",
    body: JSON.stringify({ repo_url: repoUrl }),
  });
}

export async function pollIndexStatus(jobId: string): Promise<IndexStatusResponse> {
  return apiFetch<IndexStatusResponse>(`/api/index/status/${encodeURIComponent(jobId)}`, {
    method: "GET",
    cache: "no-store",
  });
}

export async function queryRepo(repoId: string, query: string): Promise<QueryResponse> {
  return apiFetch<QueryResponse>("/api/query", {
    method: "POST",
    body: JSON.stringify({ repo_id: repoId, query }),
  });
}

export async function deleteRepo(repoId: string): Promise<void> {
  await apiFetch(`/api/repo/${encodeURIComponent(repoId)}`, { method: "DELETE" });
}

