# Multi-stage build compiling official Xiph libigloo 0.9.5 and Icecast 2.5.0 from SHA-256-verified
# source tarballs on Debian Trixie slim (multi-arch: linux/amd64 and linux/arm64/v8), with OpsCrew's
# radio agent and the Node binary it runs on. The agent runs from this image as the worker `agent`
# (template.yaml's [agent]), and the station page as the worker `studio`. HAProxy, from the
# image's own distribution, is in front of Icecast (template.yaml's [haproxy]).
FROM {{image:app}} AS builder

ARG LIBIGLOO_VERSION=0.9.5
ARG LIBIGLOO_SHA256=ea22e9119f7a2188810f99100c5155c6762d4595ae213b9ac29e69b4f0b87289
ARG ICECAST_VERSION=2.5.0
ARG ICECAST_SHA256=d9aa07c7429aec19d950ff6fd425c371f77158cd34ff220fc191b2c186c67c7a

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential \
      ca-certificates \
      curl \
      libcurl4-openssl-dev \
      librhash-dev \
      libspeex-dev \
      libssl-dev \
      libtheora-dev \
      libvorbis-dev \
      libxml2-dev \
      libxslt1-dev \
      pkg-config \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /tmp/build
RUN curl -fsSL "https://downloads.xiph.org/releases/igloo/libigloo-${LIBIGLOO_VERSION}.tar.gz" -o libigloo.tar.gz \
    && printf '%s  libigloo.tar.gz\n' "${LIBIGLOO_SHA256}" | sha256sum -c - \
    && tar -xzf libigloo.tar.gz \
    && cd "libigloo-${LIBIGLOO_VERSION}" \
    && ./configure --prefix=/usr/local \
    && make -j"$(nproc)" \
    && make install \
    && ldconfig

RUN curl -fsSL "https://downloads.xiph.org/releases/icecast/icecast-${ICECAST_VERSION}.tar.gz" -o icecast.tar.gz \
    && printf '%s  icecast.tar.gz\n' "${ICECAST_SHA256}" | sha256sum -c - \
    && tar -xzf icecast.tar.gz \
    && cd "icecast-${ICECAST_VERSION}" \
    && PKG_CONFIG_PATH=/usr/local/lib/pkgconfig ./configure --prefix=/usr/local \
    && make -j"$(nproc)" \
    && make install

FROM {{image:app}}

# Icecast's runtime libraries, and `libatomic1`, which the official Node binary links
# (template.yaml's [node-image]), from the image's own distribution. The user comes first, so that no
# package's own takes its ids: the kept folders of a station already deployed belong to them. The two
# programs' folders are created here, readable by every user.
RUN useradd --system --uid 1000 --home-dir /var/lib/icecast --shell /usr/sbin/nologin icecast \
    && apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      haproxy \
      libatomic1 \
      libcurl4t64 \
      librhash1 \
      libspeex1 \
      libssl3t64 \
      libtheora0 \
      libvorbis0a \
      libxml2 \
      libxml2-utils \
      libxslt1.1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o icecast -g icecast -m 0750 /var/lib/icecast \
    && install -d -o root -g root -m 0755 /opt/opscrew-radio-agent /opt/opscrew-station-page

COPY --from=builder --chown=root:root /usr/local/bin/icecast /usr/local/bin/icecast
COPY --from=builder --chown=root:root /usr/local/lib/libigloo* /usr/local/lib/
COPY --from=builder --chown=root:root /usr/local/share/icecast /usr/local/share/icecast
RUN ldconfig

COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh
COPY --chown=root:root --chmod=0644 opscrew-haproxy.cfg /usr/local/etc/opscrew-haproxy.cfg

# The one Node binary the agent runs on, from the official Node.js image ([node-image]), and the
# agent ([agent]), in their own folder, off `PATH`. Owned by root and read-only to the `icecast`
# user that Icecast and the agent run as.
COPY --from={{image:node}} --chown=root:root --chmod=0755 /usr/local/bin/node /opt/opscrew-radio-agent/node
COPY --chown=root:root --chmod=0644 opscrew-radio-agent.mjs /opt/opscrew-radio-agent/opscrew-radio-agent.mjs

# The station page, which runs on the same Node binary: owned by root and read-only too.
COPY --chown=root:root --chmod=0644 station-page/ /opt/opscrew-station-page/

# OpsCrew keeps `/var/lib/icecast` relative to this `WORKDIR`, never `WORKDIR` itself.
WORKDIR /var/lib
USER icecast
EXPOSE 8000

# The entrypoint is the CMD, under no ENTRYPOINT, so a worker's command replaces it (template.yaml's
# [core-workers]); under an ENTRYPOINT, that command would reach the entrypoint as its arguments. The
# vault fills the workers' and Liquidsoap's secrets in the app's environment too: `env -u` drops them
# before Icecast and HAProxy start, so only those that use them hold them (as the Stalwart template
# does).
ENTRYPOINT []
CMD ["/usr/bin/env", "--unset=OPSCREW_RADIO_AGENT_TOKEN", "--unset=STATION_PAGE_PASSWORD", "--unset=STATION_CONTROL_SECRET", "--unset=STATION_DJ_PASSWORD", "/usr/local/bin/opscrew-entrypoint.sh"]
