# Multi-stage build compiling official Xiph libigloo 0.9.5 and Icecast 2.5.0 from SHA-256-verified
# source tarballs on Debian Trixie slim (multi-arch: linux/amd64 and linux/arm64/v8).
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

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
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
    && useradd --system --uid 1000 --home-dir /var/lib/icecast --shell /usr/sbin/nologin icecast \
    && install -d -o icecast -g icecast -m 0750 /var/lib/icecast

COPY --from=builder --chown=root:root /usr/local/bin/icecast /usr/local/bin/icecast
COPY --from=builder --chown=root:root /usr/local/lib/libigloo* /usr/local/lib/
COPY --from=builder --chown=root:root /usr/local/share/icecast /usr/local/share/icecast
RUN ldconfig

COPY --chown=root:root --chmod=0755 opscrew-entrypoint.sh /usr/local/bin/opscrew-entrypoint.sh

# OpsCrew keeps `/var/lib/icecast` relative to this `WORKDIR`, never `WORKDIR` itself.
WORKDIR /var/lib
USER icecast
EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/opscrew-entrypoint.sh"]
