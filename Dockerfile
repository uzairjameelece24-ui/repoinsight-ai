FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HOME=/home/user/.cache/huggingface \
    CHROMA_DB_DIR=/app/chroma_data \
    REPOS_STORAGE_DIR=/app/cloned_repos

# Install git for shallow cloning repositories
RUN apt-get update && \
    apt-get install -y --no-install-recommends git && \
    rm -rf /var/lib/apt/lists/*

# Create non-root user (required by Hugging Face Spaces)
RUN useradd -m -u 1000 user
WORKDIR /app

# Install CPU-only PyTorch first to keep the image small, then Python deps
RUN pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Pre-cache SentenceTransformers embedding model into the image
RUN mkdir -p /home/user/.cache/huggingface /app/chroma_data /app/cloned_repos && \
    chown -R user:user /home/user /app

USER user
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('all-MiniLM-L6-v2')"

# Copy backend application source
COPY --chown=user:user config.py database.py main.py schemas.py index.html ./
COPY --chown=user:user services ./services

EXPOSE 7860

CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-7860}"]

