# Official Ollama multi-arch image, pinned by its OCI image index digest.
FROM {{image:app}}

# Run rootless so `/bin/ollama` and `/usr/lib/ollama` remain owned by root and read-only.
# Omit fixed UID/GID 1000 because `ubuntu:24.04` already allocates 1000 to the `ubuntu` user.
USER root
RUN groupadd --system ollama \
 && useradd --system --gid ollama --home-dir /home/ollama --shell /usr/sbin/nologin ollama \
 && install -d -o ollama -g ollama -m 0750 /home/ollama /home/ollama/.ollama
USER ollama

# Store all models, manifests, `server.json` and `id_ed25519` inside `/home/ollama/.ollama`.
ENV HOME=/home/ollama \
    OLLAMA_MODELS=/home/ollama/.ollama/models \
    OLLAMA_HOST=0.0.0.0:11434

# OpsCrew keeps `/home/ollama/.ollama` relative to `WORKDIR /home/ollama`, never `WORKDIR` itself.
WORKDIR /home/ollama
ENTRYPOINT ["/bin/ollama"]
CMD ["serve"]
