"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  GitBranch,
  Loader2,
  Send,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import {
  ApiError,
  DemoInfoResponse,
  IndexStage,
  RepoDetail,
  SourceReference,
  buildGitHubLineUrl,
  fetchDemoInfo,
  fetchRepos,
  pollIndexStatus,
  queryRepo,
  startIndexing,
  validateGitHubUrl,
} from "@/lib/api";
import { MarkdownAnswer } from "./MarkdownAnswer";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: SourceReference[];
  repoUrl?: string | null;
  responseTimeMs?: number | null;
}

interface ActiveRepo {
  repoId: string;
  repoUrl: string;
  label: string;
  totalFiles?: number;
  totalChunks?: number;
  isDemo?: boolean;
}

interface RepoAnalyzerProps {
  demoSignal: number;
  presetRepoUrl: { url: string; seq: number } | null;
}

const INDEX_STEPS: { key: IndexStage; label: string }[] = [
  { key: "cloning", label: "Cloning" },
  { key: "chunking", label: "Chunking" },
  { key: "embedding", label: "Embedding" },
  { key: "ready", label: "Ready" },
];

const DEFAULT_SAMPLE_QUESTIONS = [
  "What is the overall architecture and entry point of this repository?",
  "Where are the main routes, API endpoints, or core handlers defined?",
  "How are configuration, environment variables, and errors handled?",
  "Which modules handle data models or persistence?",
];

function extractOwnerRepoLabel(repoUrl: string, fallbackId: string): string {
  const match = repoUrl.match(/github\.com\/([^/]+\/[^/]+)/i);
  if (match) return match[1].replace(/\.git$/i, "");
  return fallbackId;
}

export function RepoAnalyzer({ demoSignal, presetRepoUrl }: RepoAnalyzerProps) {
  const [repoUrlInput, setRepoUrlInput] = useState("https://github.com/pallets/flask");
  const [activeRepo, setActiveRepo] = useState<ActiveRepo | null>(null);
  const [indexedRepos, setIndexedRepos] = useState<RepoDetail[]>([]);
  const [demoInfo, setDemoInfo] = useState<DemoInfoResponse | null>(null);

  // Indexing state
  const [isIndexing, setIsIndexing] = useState(false);
  const [indexStage, setIndexStage] = useState<IndexStage | null>(null);
  const [indexProgress, setIndexProgress] = useState(0);
  const [indexMessage, setIndexMessage] = useState("");
  const [indexCounts, setIndexCounts] = useState<{ files: number; chunks: number }>({
    files: 0,
    chunks: 0,
  });

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isQuerying, setIsQuerying] = useState(false);
  const [expandedSourceKey, setExpandedSourceKey] = useState<string | null>(null);

  // Friendly error & loading states
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [initializingDemo, setInitializingDemo] = useState(true);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const chatInputRef = useRef<HTMLInputElement | null>(null);

  const clearPollTimer = () => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearPollTimer();
  }, []);

  useEffect(() => {
    if (messages.length > 0 || isQuerying) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [messages, isQuerying]);

  const refreshRepoList = useCallback(async () => {
    try {
      const data = await fetchRepos();
      setIndexedRepos(data.details || []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadDemoRepo = useCallback(async (clearChat = false) => {
    setErrorMsg(null);
    setInitializingDemo(true);
    try {
      const info = await fetchDemoInfo();
      setDemoInfo(info);
      setRepoUrlInput(info.repo_url);

      if (info.ready) {
        setActiveRepo({
          repoId: info.repo_id,
          repoUrl: info.repo_url,
          label: "pallets/flask",
          totalFiles: info.total_files,
          totalChunks: info.total_chunks,
          isDemo: true,
        });
        setIndexStage("ready");
        setIndexProgress(100);
        setIndexMessage("Pre-indexed demo repository is ready.");
        if (clearChat) {
          setMessages([]);
        }
        setInitializingDemo(false);
        await refreshRepoList();
      } else if (info.stage === "error") {
        setInitializingDemo(false);
        setErrorMsg("Demo repository pre-indexing failed on the server. Try indexing a URL directly.");
      } else {
        // Demo is still warming up on backend boot — poll briefly
        setTimeout(() => {
          loadDemoRepo(false);
        }, 2000);
      }
    } catch (err) {
      setInitializingDemo(false);
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
      }
    }
  }, [refreshRepoList]);

  // Initial load: check if demo repo is ready
  useEffect(() => {
    loadDemoRepo(false);
  }, [loadDemoRepo]);

  // React to Navbar / Hero "Try the demo" clicks
  useEffect(() => {
    if (demoSignal > 0) {
      setIsIndexing(false);
      clearPollTimer();
      loadDemoRepo(true);
      setTimeout(() => chatInputRef.current?.focus(), 200);
    }
  }, [demoSignal, loadDemoRepo]);

  // React to Examples card click
  useEffect(() => {
    if (presetRepoUrl && presetRepoUrl.seq > 0) {
      setRepoUrlInput(presetRepoUrl.url);
      setErrorMsg(null);
      urlInputRef.current?.focus();
    }
  }, [presetRepoUrl]);

  const handleIndexSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);
    clearPollTimer();

    const check = validateGitHubUrl(repoUrlInput);
    if (!check.valid || !check.normalized) {
      setErrorMsg(check.error || "Please enter a valid GitHub URL.");
      return;
    }

    const normalizedUrl = check.normalized;
    setRepoUrlInput(normalizedUrl);
    setIsIndexing(true);
    setIndexStage("cloning");
    setIndexProgress(12);
    setIndexMessage("Shallow cloning repository and checking 50 MB size limit...");
    setIndexCounts({ files: 0, chunks: 0 });

    try {
      const job = await startIndexing(normalizedUrl);

      if (job.stage === "ready") {
        setIsIndexing(false);
        setIndexStage("ready");
        setIndexProgress(100);
        setIndexMessage(job.message);
        setIndexCounts({ files: job.total_files, chunks: job.total_chunks });
        setActiveRepo({
          repoId: job.repo_id,
          repoUrl: job.repo_url,
          label: extractOwnerRepoLabel(job.repo_url, job.repo_id),
          totalFiles: job.total_files,
          totalChunks: job.total_chunks,
          isDemo: job.repo_id === demoInfo?.repo_id,
        });
        setMessages([]);
        await refreshRepoList();
        return;
      }

      const poll = async () => {
        try {
          const status = await pollIndexStatus(job.job_id);
          setIndexStage(status.stage);
          setIndexProgress(status.progress);
          setIndexMessage(status.message || "Processing repository...");
          setIndexCounts({
            files: status.total_files || 0,
            chunks: status.total_chunks || 0,
          });

          if (status.stage === "ready") {
            setIsIndexing(false);
            setActiveRepo({
              repoId: status.repo_id,
              repoUrl: status.repo_url,
              label: extractOwnerRepoLabel(status.repo_url, status.repo_id),
              totalFiles: status.total_files,
              totalChunks: status.total_chunks,
              isDemo: status.repo_id === demoInfo?.repo_id,
            });
            setMessages([]);
            await refreshRepoList();
            setTimeout(() => chatInputRef.current?.focus(), 150);
          } else if (status.stage === "error") {
            setIsIndexing(false);
            setErrorMsg(status.error || status.message || "Repository indexing failed.");
          } else {
            pollTimerRef.current = setTimeout(poll, 900);
          }
        } catch (pollErr) {
          setIsIndexing(false);
          setErrorMsg(
            pollErr instanceof ApiError
              ? pollErr.message
              : "Lost connection while checking indexing status."
          );
        }
      };

      pollTimerRef.current = setTimeout(poll, 700);
    } catch (err) {
      setIsIndexing(false);
      setIndexStage(null);
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : "Failed to start repository indexing. Please check your URL and try again."
      );
    }
  };

  const handleAskQuestion = async (questionText?: string) => {
    const q = (questionText ?? chatInput).trim();
    if (!q || !activeRepo || isQuerying) return;

    setErrorMsg(null);
    if (!questionText) setChatInput("");

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: q,
    };

    setMessages((prev) => [...prev, userMsg]);
    setIsQuerying(true);

    try {
      const res = await queryRepo(activeRepo.repoId, q);
      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: res.answer,
        sources: res.sources || [],
        repoUrl: res.repo_url || activeRepo.repoUrl,
        responseTimeMs: res.response_time_ms,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const friendly =
        err instanceof ApiError
          ? err.message
          : "Something went wrong while generating an answer. Please try again.";
      setErrorMsg(friendly);
    } finally {
      setIsQuerying(false);
    }
  };

  const handleSelectExistingRepo = (repoId: string) => {
    const match = indexedRepos.find((r) => r.repo_id === repoId);
    if (!match) return;
    const url = match.repo_url || demoInfo?.repo_url || "";
    setActiveRepo({
      repoId: match.repo_id,
      repoUrl: url,
      label: extractOwnerRepoLabel(url, match.repo_id),
      totalFiles: match.total_files,
      totalChunks: match.total_chunks,
      isDemo: match.is_demo,
    });
    if (url) setRepoUrlInput(url);
    setMessages([]);
    setErrorMsg(null);
  };

  const sampleQuestions =
    activeRepo?.isDemo && demoInfo?.sample_questions?.length
      ? demoInfo.sample_questions
      : DEFAULT_SAMPLE_QUESTIONS;

  const activeStepIndex = indexStage
    ? INDEX_STEPS.findIndex((s) => s.key === indexStage)
    : -1;

  return (
    <section id="analyzer" className="mx-auto max-w-[1200px] px-4 pb-16 sm:px-6">
      <div className="rounded-[24px] border border-slate-200/75 bg-white p-6 shadow-[0_24px_70px_-20px_rgba(15,23,42,0.1)] sm:p-8 lg:p-10">
        {/* Card Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-6 sm:flex-row sm:items-end">
          <div>
            <span className="font-mono text-[11px] font-semibold tracking-[0.14em] text-[#ea580c] uppercase">
              RAG ENGINE
            </span>
            <h2 className="mt-1.5 text-2xl font-bold tracking-tight text-[#0f172a] sm:text-[28px]">
              Analyze a Repository
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Shallow clone • Language-aware chunking • Line-level citations
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {indexedRepos.length > 1 && activeRepo && (
              <select
                aria-label="Switch indexed repository"
                value={activeRepo.repoId}
                onChange={(e) => handleSelectExistingRepo(e.target.value)}
                className="rounded-full border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs text-slate-700 focus:border-orange-300 focus:outline-none"
              >
                {indexedRepos.map((repo) => (
                  <option key={repo.repo_id} value={repo.repo_id}>
                    {extractOwnerRepoLabel(repo.repo_url || "", repo.repo_id)}
                    {repo.is_demo ? " (demo)" : ""}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => loadDemoRepo(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-orange-200 bg-[#fff5eb] px-4 py-2 text-xs font-medium text-[#c2410c] transition-all hover:border-orange-300 hover:bg-orange-100/70"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Try the demo (pallets/flask)</span>
            </button>
          </div>
        </div>

        {/* URL Input Form */}
        <form onSubmit={handleIndexSubmit} className="mt-6">
          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="relative flex-1">
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-4 text-slate-400">
                <GitBranch className="h-4 w-4" />
              </div>
              <input
                ref={urlInputRef}
                type="text"
                value={repoUrlInput}
                onChange={(e) => setRepoUrlInput(e.target.value)}
                placeholder="https://github.com/owner/repo"
                aria-label="GitHub repository URL"
                disabled={isIndexing}
                className="w-full rounded-xl border border-slate-200 bg-slate-50/60 py-3.5 pr-4 pl-11 font-mono text-sm text-slate-900 placeholder:text-slate-400 transition-all focus:border-[#0f172a] focus:bg-white focus:ring-2 focus:ring-slate-900/10 focus:outline-none disabled:opacity-60"
              />
            </div>

            <button
              type="submit"
              disabled={isIndexing}
              className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0f172a] px-6 py-3.5 text-sm font-medium text-white shadow-sm transition-all hover:bg-[#1e293b] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              {isIndexing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-orange-300" />
                  <span>Indexing...</span>
                </>
              ) : (
                <>
                  <Code2 className="h-4 w-4 text-orange-300" />
                  <span>Index Repo</span>
                </>
              )}
            </button>
          </div>
          <p className="mt-2 font-mono text-[11px] text-slate-400">
            Supports public GitHub repositories up to 50 MB • Rate limit: 10 questions/min
          </p>
        </form>

        {/* Friendly Error Banner */}
        {errorMsg && (
          <div
            role="alert"
            className="mt-5 flex items-start justify-between gap-3 rounded-2xl border border-red-200 bg-red-50/80 px-4 py-3.5 text-sm text-red-800"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label="Dismiss error"
              className="cursor-pointer rounded-lg p-1 text-red-500 hover:bg-red-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Progress State while Indexing */}
        {isIndexing && (
          <div className="mt-6 rounded-2xl border border-slate-200/80 bg-slate-50/70 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-[#ea580c]" />
                <span className="text-sm font-medium text-slate-800">
                  {indexMessage || "Indexing repository..."}
                </span>
              </div>
              <span className="font-mono text-xs font-medium text-slate-500">
                {indexProgress}%
                {indexCounts.files > 0
                  ? ` • ${indexCounts.files} files / ${indexCounts.chunks} chunks`
                  : ""}
              </span>
            </div>

            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#ea580c] to-purple-600 transition-all duration-500"
                style={{ width: `${Math.max(8, indexProgress)}%` }}
              />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {INDEX_STEPS.map((step, idx) => {
                const isDone = activeStepIndex > idx || indexStage === "ready";
                const isCurrent = activeStepIndex === idx && indexStage !== "ready";
                return (
                  <div
                    key={step.key}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 font-mono text-xs transition-colors ${
                      isDone
                        ? "border-emerald-200 bg-emerald-50/80 text-emerald-700"
                        : isCurrent
                        ? "border-orange-200 bg-orange-50/90 font-semibold text-[#c2410c]"
                        : "border-slate-200/70 bg-white text-slate-400"
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    ) : isCurrent ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#ea580c]" />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-slate-300" />
                    )}
                    <span>{step.label}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Loading Skeleton while Demo Initializes on Cold Boot */}
        {!activeRepo && initializingDemo && !isIndexing && (
          <div className="mt-6 space-y-3 rounded-2xl border border-slate-100 bg-slate-50/60 p-6">
            <div className="flex items-center gap-2 text-xs font-mono text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#ea580c]" />
              <span>Preparing pre-indexed pallets/flask demo repository...</span>
            </div>
            <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200/80" />
            <div className="h-24 w-full animate-pulse rounded-xl bg-slate-200/60" />
          </div>
        )}

        {/* Active Chat Interface */}
        {activeRepo && !isIndexing && (
          <div className="mt-7 rounded-2xl border border-slate-200/80 bg-[#fcfcfd] overflow-hidden">
            {/* Active Repo Status Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 bg-slate-50/90 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                <span className="font-mono text-xs font-semibold text-[#0f172a]">
                  {activeRepo.label}
                </span>
                {activeRepo.isDemo && (
                  <span className="rounded-md border border-orange-200 bg-[#fff3e8] px-2 py-0.5 font-mono text-[10px] font-medium text-[#c2410c]">
                    DEMO READY
                  </span>
                )}
                {activeRepo.totalChunks ? (
                  <span className="font-mono text-[11px] text-slate-500">
                    {activeRepo.totalFiles ? `${activeRepo.totalFiles} files • ` : ""}
                    {activeRepo.totalChunks} chunks
                  </span>
                ) : null}
              </div>

              {activeRepo.repoUrl && (
                <a
                  href={activeRepo.repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-500 transition-colors hover:text-[#0f172a]"
                >
                  <span>View on GitHub</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            {/* Chat Messages */}
            <div className="max-h-[520px] min-h-[260px] space-y-5 overflow-y-auto p-4 sm:p-6">
              {messages.length === 0 && !isQuerying && (
                <div className="flex flex-col items-center justify-center py-8 text-center">
                  <div className="flex h-11 w-11 items-center justify-center rounded-full border border-purple-100 bg-purple-50 text-purple-600">
                    <Terminal className="h-5 w-5" />
                  </div>
                  <h3 className="mt-3 text-base font-semibold text-[#0f172a]">
                    Ready to answer questions about{" "}
                    <span className="font-mono text-[#ea580c]">{activeRepo.label}</span>
                  </h3>
                  <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                    Ask anything about the architecture, routing, state management, or
                    pick one of the sample questions below.
                  </p>
                </div>
              )}

              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${
                    msg.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  {msg.role === "user" ? (
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-[#0f172a] px-4 py-2.5 text-sm text-white shadow-xs sm:max-w-[75%]">
                      {msg.content}
                    </div>
                  ) : (
                    <div className="w-full rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs sm:p-5">
                      <div className="mb-2.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold tracking-wider text-[#ea580c] uppercase">
                          RepoInsight Answer
                        </span>
                        {msg.responseTimeMs ? (
                          <span className="font-mono text-[11px] text-slate-400">
                            {(msg.responseTimeMs / 1000).toFixed(2)}s
                          </span>
                        ) : null}
                      </div>

                      <MarkdownAnswer content={msg.content} />

                      {/* Clickable GitHub Line Citation Chips */}
                      {msg.sources && msg.sources.length > 0 && (
                        <div className="mt-4 border-t border-slate-100 pt-3.5">
                          <div className="mb-2 font-mono text-[11px] font-medium text-slate-500">
                            Citations (click to open exact lines on GitHub)
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {msg.sources.map((src, idx) => {
                              const chipKey = `${msg.id}-${idx}`;
                              const ghUrl = buildGitHubLineUrl(
                                msg.repoUrl,
                                src.file_path,
                                src.line_start,
                                src.line_end
                              );
                              const isExpanded = expandedSourceKey === chipKey;
                              const label = `${src.file_path}:${src.line_start}-${src.line_end}`;

                              return (
                                <div key={chipKey} className="inline-flex items-center">
                                  {ghUrl ? (
                                    <a
                                      href={ghUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title={`Open ${label} on GitHub`}
                                      className="inline-flex items-center gap-1.5 rounded-l-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-700 transition-colors hover:border-orange-300 hover:bg-orange-50/70 hover:text-[#c2410c]"
                                    >
                                      <span>{label}</span>
                                      <ExternalLink className="h-3 w-3 opacity-65" />
                                    </a>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 rounded-l-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-700">
                                      {label}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedSourceKey(isExpanded ? null : chipKey)
                                    }
                                    title="Preview retrieved snippet"
                                    aria-label={`Preview snippet for ${label}`}
                                    className={`inline-flex cursor-pointer items-center rounded-r-lg border border-l-0 px-1.5 py-1 text-slate-500 transition-colors ${
                                      isExpanded
                                        ? "border-orange-300 bg-orange-50 text-[#c2410c]"
                                        : "border-slate-200 bg-white hover:bg-slate-100"
                                    }`}
                                  >
                                    {isExpanded ? (
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                </div>
                              );
                            })}
                          </div>

                          {/* Expanded Snippet Preview */}
                          {msg.sources.map((src, idx) => {
                            const chipKey = `${msg.id}-${idx}`;
                            if (expandedSourceKey !== chipKey) return null;
                            return (
                              <div
                                key={`${chipKey}-preview`}
                                className="mt-3 overflow-hidden rounded-xl border border-slate-800 bg-[#0f172a]"
                              >
                                <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-1.5 font-mono text-[11px] text-slate-300">
                                  <span>
                                    {src.file_path} (Lines {src.line_start}–{src.line_end})
                                  </span>
                                  <span className="uppercase text-slate-400">
                                    {src.language}
                                  </span>
                                </div>
                                <pre className="max-h-60 overflow-auto p-3.5 font-mono text-xs leading-relaxed text-slate-200">
                                  <code>{src.content}</code>
                                </pre>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {/* Loading Skeleton while Querying */}
              {isQuerying && (
                <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
                  <div className="flex items-center gap-2 font-mono text-[11px] font-semibold text-[#ea580c]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Retrieving relevant chunks & querying Groq LLM...</span>
                  </div>
                  <div className="mt-3.5 space-y-2.5">
                    <div className="h-3.5 w-3/4 animate-pulse rounded bg-slate-200/80" />
                    <div className="h-3.5 w-full animate-pulse rounded bg-slate-100" />
                    <div className="h-3.5 w-5/6 animate-pulse rounded bg-slate-100" />
                  </div>
                </div>
              )}

              <div ref={chatEndRef} />
            </div>

            {/* Chat Input & Sample Question Pills */}
            <div className="border-t border-slate-200/70 bg-white p-4 sm:p-5">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAskQuestion();
                }}
                className="flex gap-2.5"
              >
                <input
                  ref={chatInputRef}
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  disabled={isQuerying}
                  placeholder={`Ask a question about ${activeRepo.label}...`}
                  aria-label="Ask a question about the repository"
                  className="flex-1 rounded-xl border border-slate-200 bg-slate-50/60 px-4 py-3 text-sm text-slate-900 placeholder:text-slate-400 transition-all focus:border-[#0f172a] focus:bg-white focus:ring-2 focus:ring-slate-900/10 focus:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={isQuerying || !chatInput.trim()}
                  className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#0f172a] px-5 py-3 text-sm font-medium text-white shadow-xs transition-all hover:bg-[#1e293b] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isQuerying ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4 text-orange-300" />
                  )}
                  <span className="hidden sm:inline">Ask</span>
                </button>
              </form>

              {/* Sample Questions Pills */}
              <div className="mt-3.5 flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] font-medium text-slate-400">
                  Try asking:
                </span>
                {sampleQuestions.slice(0, 4).map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={isQuerying}
                    onClick={() => handleAskQuestion(q)}
                    className="cursor-pointer rounded-full border border-slate-200/90 bg-slate-50/90 px-3 py-1.5 text-left text-xs text-slate-600 transition-all hover:border-orange-200 hover:bg-orange-50/60 hover:text-[#c2410c] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

