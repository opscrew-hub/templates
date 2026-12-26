# HAProxy's official image, pinned by its index digest. Its program is copied with the libraries it
# was built with, loader included, so it runs the same on Ollama's older Ubuntu.
FROM {{image:haproxy}} AS haproxy
USER root
RUN set -eux; \
	mkdir /out; \
	cp /usr/local/sbin/haproxy /out/haproxy; \
	ldd /out/haproxy | awk '$2 == "=>" { print $3 }' | xargs cp -L -t /out; \
	cp -L "$(ldd /out/haproxy | awk '/\/ld-linux/ { print $1 }')" /out/ld.so

# Official Ollama multi-arch image, pinned by its OCI image index digest.
FROM {{image:app}}

# Run rootless so `/bin/ollama` and `/usr/lib/ollama` remain owned by root and read-only.
# Omit fixed UID/GID 1000 because `ubuntu:24.04` already allocates 1000 to the `ubuntu` user.
USER root
COPY --from=haproxy --chown=root:root /out /opt/haproxy
COPY --chown=root:root --chmod=0644 haproxy.cfg /etc/haproxy.cfg
COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh
# The build fails when HAProxy can't run here or refuses its configuration.
RUN groupadd --system ollama \
 && useradd --system --gid ollama --home-dir /home/ollama --shell /usr/sbin/nologin ollama \
 && install -d -o ollama -g ollama -m 0750 /home/ollama /home/ollama/.ollama \
 && /opt/haproxy/ld.so --library-path /opt/haproxy /opt/haproxy/haproxy -c -f /etc/haproxy.cfg
USER ollama

# Store all models, manifests, `server.json` and `id_ed25519` inside `/home/ollama/.ollama`. Ollama
# listens only inside the container; HAProxy serves 11434.
ENV HOME=/home/ollama \
    OLLAMA_MODELS=/home/ollama/.ollama/models \
    OLLAMA_HOST=127.0.0.1:11435

# OpsCrew keeps `/home/ollama/.ollama` relative to `WORKDIR /home/ollama`, never `WORKDIR` itself.
WORKDIR /home/ollama
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
CMD []
