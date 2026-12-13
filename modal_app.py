"""
modal_app.py — Deploy RepoInsight AI FastAPI backend on Modal (free tier, 2 GB RAM).

Usage:
  1. pip install modal
  2. modal setup
  3. modal secret create repoinsight-secrets GROQ_API_KEY=gsk_...
  4. modal deploy modal_app.py
"""

import modal

app = modal.App("repoinsight-ai")

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("git")
    .pip_install("torch==2.5.1", extra_index_url="https://download.pytorch.org/whl/cpu")
    .pip_install_from_requirements("requirements.txt")
    .add_local_file("config.py", "/root/config.py")
    .add_local_file("database.py", "/root/database.py")
    .add_local_file("main.py", "/root/main.py")
    .add_local_file("schemas.py", "/root/schemas.py")
    .add_local_file("index.html", "/root/index.html")
    .add_local_dir("services", "/root/services")
)


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("repoinsight-secrets")],
    memory=2048,
    scaledown_window=300,
    min_containers=0,
)
@modal.asgi_app()
def fastapi_app():
    import sys
    sys.path.insert(0, "/root")
    from main import app as web_app
    return web_app

